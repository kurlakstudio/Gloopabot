'use strict';

// /admin_stump (стенд): кого можно отправить в самоиграйку с пнём, повтор не начинает второй бой.

jest.mock('../../src/repositories/players', () => ({ getSlime: jest.fn(), setAutoplay: jest.fn() }));
const players = require('../../src/repositories/players');
const { toggleAutoplay, parseAutoplayArgs, startStumpFight, serenade, parseSerenadeArgs, parseNewsKind, previewNews, NEWS_KINDS } = require('../../src/services/adminAutoplayService');
const { renderMessage } = require('../../src/worker/sender');

describe('adminAutoplayService.startStumpFight', () => {
  const now = new Date('2026-12-12T10:00:00Z');
  const combat = { startDirectFight: jest.fn() };
  beforeEach(() => jest.clearAllMocks());
  const run = (slime) => { players.getSlime.mockResolvedValue(slime); return startStumpFight({}, combat, 7, now); };

  test('свободный слайм: самоиграйка с места и бой с пнём (АФК-тактика)', async () => {
    expect(await run({ id: 7, q: 1, r: 2, state: 'alive', afk: false, activity: null })).toEqual({ ok: true });
    expect(players.setAutoplay).toHaveBeenCalledWith({}, 7, now, { origin: { q: 1, r: 2 }, next_wander_at: null });
    expect(combat.startDirectFight).toHaveBeenCalledWith(7, 'stump', { afk: true, tactic: 'counter' });
  });

  test('повтор во время боя с пнём в самоиграйке — «уже», без второго боя', async () => {
    const r = await run({ id: 7, state: 'alive', afk: false, autoplay_since: now, activity: { type: 'fight', monster: 'stump' } });
    expect(r).toEqual({ ok: true, already: true });
    expect(combat.startDirectFight).not.toHaveBeenCalled();
  });

  test('отказы: нет слайма, погиб, АФК, занят (в т. ч. ручной бой с пнём)', async () => {
    expect(await run(null)).toEqual({ ok: false, reason: 'no_slime' });
    expect(await run({ id: 7, state: 'dead' })).toEqual({ ok: false, reason: 'dead' });
    expect(await run({ id: 7, state: 'alive', afk: true, activity: null })).toEqual({ ok: false, reason: 'afk' });
    expect(await run({ id: 7, state: 'alive', afk: false, activity: { type: 'gather' } })).toEqual({ ok: false, reason: 'busy' });
    expect(await run({ id: 7, state: 'alive', afk: false, autoplay_since: null, activity: { type: 'fight', monster: 'stump' } }))
      .toEqual({ ok: false, reason: 'busy' });
    expect(players.setAutoplay).not.toHaveBeenCalled();
    expect(combat.startDirectFight).not.toHaveBeenCalled();
  });
});

describe('adminAutoplayService.serenade (/admin_serenade)', () => {
  const now = new Date('2026-12-13T10:00:00Z');
  const afk = { sing: jest.fn() };
  beforeEach(() => jest.clearAllMocks());
  const db = (to, practice) => ({ query: jest.fn(async (sql) => ({ rows: /slime_skills/.test(sql) ? (practice === undefined ? [] : [{ practice }]) : (to ? [to] : []) })) });

  test('чужой слайм на клетке — серенада ему и практика «Поручений» (целая часть)', async () => {
    const me = { id: 7, house_id: 1, q: 2, r: 3, state: 'alive' };
    players.getSlime.mockResolvedValue(me);
    const d = db({ id: '9', name: 'Мишень' }, 2.7);
    expect(await serenade(d, afk, 7, now)).toEqual({ ok: true, to: 'Мишень', practice: 2 });
    expect(afk.sing).toHaveBeenCalledWith(me, 9, now);
    expect(d.query.mock.calls[0][1]).toEqual([1, 2, 3]); // чужой род, та же клетка
  });

  test('me: чужой слайм поёт выбранному — сообщение получит админ', async () => {
    const me = { id: 7, house_id: 1, q: 2, r: 3, state: 'alive' };
    const dummy = { id: 9, house_id: 4, q: 2, r: 3, state: 'alive' };
    players.getSlime.mockImplementation(async (d, id) => (id === 7 ? me : dummy));
    const d = db({ id: '9', name: 'Мишень' }, 1);
    expect(await serenade(d, afk, 7, now, { reverse: true })).toEqual({ ok: true, to: 'Мишень', practice: 1 });
    expect(afk.sing).toHaveBeenCalledWith(dummy, 7, now);
    players.getSlime.mockReset();
  });

  test('аргументы: пусто — поёт выбранный, me — поют ему, иначе подсказка', () => {
    expect(parseSerenadeArgs('')).toEqual({ reverse: false });
    expect(parseSerenadeArgs(undefined)).toEqual({ reverse: false });
    expect(parseSerenadeArgs(' ME ')).toEqual({ reverse: true });
    expect(parseSerenadeArgs('x')).toBeNull();
  });

  test('отказы: нет слайма, погиб, на клетке никого чужого — без серенады', async () => {
    players.getSlime.mockResolvedValue(null);
    expect(await serenade(db(), afk, 7, now)).toEqual({ ok: false, reason: 'no_slime' });
    players.getSlime.mockResolvedValue({ id: 7, state: 'dead' });
    expect(await serenade(db(), afk, 7, now)).toEqual({ ok: false, reason: 'dead' });
    players.getSlime.mockResolvedValue({ id: 7, house_id: 1, q: 0, r: 0, state: 'alive' });
    expect(await serenade(db(null), afk, 7, now)).toEqual({ ok: false, reason: 'no_audience' });
    expect(afk.sing).not.toHaveBeenCalled();
  });
});

describe('adminAutoplayService: /admin_news', () => {
  beforeEach(() => jest.clearAllMocks());

  test('аргумент: пусто — fled, известный провал, иначе null', () => {
    expect(parseNewsKind('')).toBe('fled');
    expect(parseNewsKind(' Snore ')).toBe('snore');
    expect(parseNewsKind('sang_stump')).toBe('sang_stump');
    expect(parseNewsKind('fled 2')).toBeNull();
    expect(parseNewsKind('xyz')).toBeNull();
    expect(NEWS_KINDS).toHaveLength(15); // +2: видения и «заплутал» Грибного плуталы (2026-12-26)
  });

  test('каждый провал: текст Весточки с шуткой, без пустых подстановок; в базу не пишет', async () => {
    players.getSlime.mockResolvedValue({ id: 7, name: 'Бочонок' });
    for (const kind of NEWS_KINDS) {
      const r = await previewNews({}, 7, kind, () => 0.5);
      expect(r.ok).toBe(true);
      expect(r.payload.joke.key).toBe(`autoplay_news_joke.${kind}`);
      for (const lang of ['ru', 'en']) {
        const text = renderMessage(r.payload, lang);
        expect(text).not.toMatch(/\{\{|\}\}/);
        expect(text.split('\n')).toHaveLength(2);
      }
    }
    expect(players.setAutoplay).not.toHaveBeenCalled();
  });

  test('разные random — разные шутки', async () => {
    players.getSlime.mockResolvedValue({ id: 7, name: 'Бочонок' });
    const a = renderMessage((await previewNews({}, 7, 'fled', () => 0)).payload, 'ru');
    const b = renderMessage((await previewNews({}, 7, 'fled', () => 0.5)).payload, 'ru');
    expect(a).toContain('Храбрость копит, добычу — нет.');
    expect(a).not.toBe(b);
  });

  test('нет слайма — отказ', async () => {
    players.getSlime.mockResolvedValue(null);
    expect(await previewNews({}, 7, 'fled')).toEqual({ ok: false, reason: 'no_slime' });
  });
});

describe('/admin_autoplay (стенд): самоиграйка выбранного слайма сразу', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  const db = { query: jest.fn(async () => ({ rows: [{ id: 1 }] })), transaction: (fn) => fn(db) };
  beforeEach(() => jest.clearAllMocks());
  const run = (slime, mode = 'on') => { players.getSlime.mockResolvedValue(slime); return toggleAutoplay(db, 7, mode, now); };
  const free = { id: 7, q: 1, r: 2, state: 'alive', afk: false, activity: null, autoplay_since: null, inspired_until: '2026-12-16T10:00:00Z' };

  test('аргументы: пусто — on, off — off, прочее — подсказка', () => {
    expect(parseAutoplayArgs('')).toBe('on');
    expect(parseAutoplayArgs(' OFF ')).toBe('off');
    expect(parseAutoplayArgs('x')).toBeNull();
  });

  test('свободный слайм — самоиграйка с места и первая мысль сейчас', async () => {
    expect(await run(free)).toEqual({ ok: true });
    expect(players.setAutoplay).toHaveBeenCalledWith(db, 7, now, { origin: { q: 1, r: 2 }, next_wander_at: null });
    expect(db.query).toHaveBeenCalledTimes(1); // scheduleThink — одно событие
  });

  test('повтор — «уже», без второго события; off — выкл., повтор off — «уже»', async () => {
    expect(await run({ ...free, autoplay_since: now })).toEqual({ ok: true, already: true });
    expect(await run({ ...free, autoplay_since: now }, 'off')).toEqual({ ok: true });
    expect(players.setAutoplay).toHaveBeenCalledWith(db, 7, null);
    expect(await run(free, 'off')).toEqual({ ok: true, already: true });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('отказы: нет слайма, погиб, АФК, занят, нет вдохновения', async () => {
    expect(await run(null)).toEqual({ ok: false, reason: 'no_slime' });
    expect(await run({ ...free, state: 'dead' })).toEqual({ ok: false, reason: 'dead' });
    expect(await run({ ...free, afk: true })).toEqual({ ok: false, reason: 'afk' });
    expect(await run({ ...free, activity: { type: 'gather' } })).toEqual({ ok: false, reason: 'busy' });
    expect(await run({ ...free, inspired_until: null })).toEqual({ ok: false, reason: 'no_inspiration' });
    expect(players.setAutoplay).not.toHaveBeenCalled();
  });
});
