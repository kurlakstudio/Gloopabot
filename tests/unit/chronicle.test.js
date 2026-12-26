'use strict';

// Летопись мира (GDD §8.2.3): тексты, шутки, формат сообщения, адрес группы.

const ru = require('../../src/locales/ru.json');
const en = require('../../src/locales/en.json');
const { renderFeed } = require('../../src/worker/sender');
const worldFeed = require('../../src/services/worldFeedService');

const placeholders = (s) => [...String(s).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();

describe('летопись мира: тексты', () => {
  test('у каждого события — шаблон с шуткой и пул ≥ 3 шуток на обоих языках, пулы одной длины', () => {
    for (const event of Object.keys(ru.feed)) {
      for (const loc of [ru, en]) {
        expect([event, loc.feed[event]]).toEqual([event, expect.stringContaining('<i>{{joke}}</i>')]);
        expect([event, Array.isArray(loc.feed_joke[event]) && loc.feed_joke[event].length >= 3]).toEqual([event, true]);
      }
      // Номер шутки общий для RU и EN — пулы должны совпадать по длине.
      expect([event, ru.feed_joke[event].length]).toEqual([event, en.feed_joke[event].length]);
      expect([event, placeholders(ru.feed[event])]).toEqual([event, placeholders(en.feed[event])]);
    }
  });

  test('у каждого раздела — заголовок и хештег без пробелов', () => {
    for (const s of worldFeed.SECTIONS) {
      for (const loc of [ru, en]) {
        expect(loc.chronicle[`section_${s}`]).toBeTruthy();
        expect(loc.chronicle[`tag_${s}`]).toMatch(/^\S+$/);
      }
    }
  });
});

describe('летопись мира: сообщение', () => {
  test('«📜 ЛЕТОПИСЬ · раздел», событие, шутка (тот же вариант на обоих языках), хештеги', () => {
    const payload = {
      key: 'feed.war_declared', section: 'war', params: { attacker: 'Бульки', defender: '&lt;Тягучие&gt;' },
      localized: { territory: { ru: 'Трихолмье', en: 'Three Hills' } }, joke: { key: 'feed_joke.war_declared', i: 2 }
    };
    const r = renderFeed({ ...payload, lang: 'ru' });
    expect(r.split('\n')).toEqual([
      '📜 <b>ЛЕТОПИСЬ · ВОЙНА</b>',
      '⚔️ Война! Род <b>Бульки</b> напал на род <b>&lt;Тягучие&gt;</b>, цель — «Трихолмье».',
      `<i>${ru.feed_joke.war_declared[2]}</i>`,
      '',
      '#Летопись #Война'
    ]);
    const e = renderFeed({ ...payload, lang: 'en' });
    expect(e).toContain('📜 <b>CHRONICLE · WAR</b>');
    expect(e).toContain('“Three Hills”');
    expect(e).toContain(`<i>${en.feed_joke.war_declared[2]}</i>`);
    expect(e.endsWith('#Chronicle #War')).toBe(true);
  });

  test('новое имя владения: ступень, старое имя на языке темы, новое — одно, род', () => {
    const payload = (kind) => ({
      key: 'feed.land_renamed', section: 'land', params: { house: 'Бульки', name: 'Тихий Омут' }, keys: { unit: `chronicle.unit_${kind}` },
      localized: { territory: { ru: 'Луг', en: 'Meadow' } }
    });
    const line = (kind, lang) => renderFeed({ ...payload(kind), lang }).split('\n')[1];
    expect(line('barony', 'ru')).toBe('🏰 Баронство «Луг» отныне зовётся <b>«Тихий Омут»</b> — так решил род <b>Бульки</b>.');
    expect(line('kingdom', 'en')).toBe('🏰 The kingdom of “Meadow” is now called <b>“Тихий Омут”</b> — so decided house <b>Бульки</b>.');
    expect(['county', 'duchy'].map((k) => line(k, 'ru').split(' ')[1])).toEqual(['Графство', 'Герцогство']);
    expect(renderFeed({ ...payload('barony'), lang: 'ru' })).toContain('#Летопись #Земля');
  });

  test('старое сообщение ленты (без раздела) — как было, без заголовка', () => {
    expect(renderFeed({ key: 'feed.season', keys: { season: 'season.summer', hint: 'season.hint_summer' }, lang: 'ru' }))
      .not.toContain('ЛЕТОПИСЬ');
  });
});

describe('летопись мира: картинка босса', () => {
  const { drawBossCard, cardKey, drawBuildingCard, buildingKey } = require('../../src/services/bossCard');
  const { MONSTERS } = require('../../src/constants/monsters');
  test('есть у каждого рейд-босса, молодого и стража руин — JPEG; неизвестный ключ — null', () => {
    const jpeg = (b) => b && b[0] === 0xff && b[1] === 0xd8;
    for (const [key, m] of Object.entries(MONSTERS)) if (m.raid) expect([key, jpeg(drawBossCard(key))]).toEqual([key, true]);
    expect(drawBossCard('nope')).toBeNull();
    expect(drawBossCard('../../x')).toBeNull();
  });

  test('рождение и победа — разные картинки; на победе — слайм по характеру, без характера и без слайма — тоже рисуется', () => {
    const { TEMPERAMENT_KEYS } = require('../../src/constants/autoplay');
    const same = (a, b) => Buffer.compare(a, b) === 0;
    const win = (temperament) => drawBossCard('jam_giant', { scene: 'victory', winner: { temperament } });
    const nobody = drawBossCard('jam_giant', { scene: 'victory' });
    expect(same(drawBossCard('jam_giant'), nobody)).toBe(false);
    const all = TEMPERAMENT_KEYS.map(win);
    for (const [i, a] of all.entries()) {
      expect(same(a, nobody)).toBe(false);
      for (const b of all.slice(i + 1)) expect(same(a, b)).toBe(false);
    }
    expect(same(win(null), nobody)).toBe(false);
    expect(same(win('brawler'), win('brawler'))).toBe(true); // одна сцена — одна картинка
  });

  test('постройка: у каждого вида — картинка стройки и готового здания, они разные; неизвестный вид — готового нет', () => {
    const { BUILDINGS } = require('../../src/constants/buildings');
    for (const kind of Object.keys(BUILDINGS)) {
      const [site, ready] = [drawBuildingCard({ kind, site: true }), drawBuildingCard({ kind })];
      expect([kind, Boolean(site), Boolean(ready)]).toEqual([kind, true, true]);
      expect(Buffer.compare(site, ready)).not.toBe(0);
    }
    expect(drawBuildingCard({ kind: 'nope' })).toBeNull();
    expect(drawBuildingCard({ kind: '../x', site: true })).toBeNull();
    expect([buildingKey({ kind: 'farm' }), buildingKey({ kind: 'farm', site: true })]).toEqual(['building.farm', 'building.farm.site']);
  });

  test('ключ картинки: босс, сцена и облик победителя', () => {
    expect(cardKey('old_oak')).toBe('old_oak');
    expect(cardKey('old_oak', { scene: 'victory' })).toBe('old_oak.victory.none');
    expect(cardKey('old_oak', { scene: 'victory', winner: { slimeId: 5, temperament: 'brawler' } })).toBe('old_oak.victory.own_brawler');
  });
});

describe('летопись мира: сцены событий', () => {
  const { drawScene, sceneKey, SCENE_TYPES } = require('../../src/services/feedScenes');
  const { SKILL_ART, SEASON_LOOK_CARD, EYES } = require('../../src/constants/feed-art');
  const { SKILLS } = require('../../src/constants/skills');
  const { SEASONS } = require('../../src/constants/world');
  const { TEMPERAMENT_KEYS } = require('../../src/constants/autoplay');
  const fs = require('fs');
  const path = require('path');
  const jpeg = (b) => Boolean(b) && b[0] === 0xff && b[1] === 0xd8;
  const [slime, a, b] = ['tourist', 'brawler', 'coward'].map((temperament) => ({ temperament }));

  test('каждая сцена рисуется — и с данными, и без них; неизвестная — null', () => {
    const extra = { skill: 'fishing', world: true, monster: 'coin_golem', item: 'copper_sword', rank: 'duchy', building: 'smithy', season: 'winter' };
    for (const type of SCENE_TYPES) {
      expect([type, jpeg(drawScene({ type, slime, a, b, ...extra }))]).toEqual([type, true]);
      expect([type, jpeg(drawScene({ type }))]).toEqual([type, true]);
    }
    for (const bad of [null, {}, { type: 'nope' }, { type: 'constructor' }]) expect(drawScene(bad)).toBeNull();
    expect(jpeg(drawScene({ type: 'craft', item: '../../x', slime: { temperament: '../x' } }))).toBe(true);
  });

  test('новое имя владения: у каждого ранга своя картинка, и это не сцена титула', () => {
    const cards = ['barony', 'county', 'duchy', 'kingdom'].map((rank) => drawScene({ type: 'land_renamed', slime, rank }));
    for (const [i, x] of cards.entries()) for (const y of cards.slice(i + 1)) expect(Buffer.compare(x, y)).not.toBe(0);
    expect(Buffer.compare(cards[3], drawScene({ type: 'title', slime, rank: 'kingdom' }))).not.toBe(0);
    expect(sceneKey({ type: 'land_renamed', slime, rank: 'duchy' })).not.toBe(sceneKey({ type: 'land_renamed', slime, rank: 'barony' }));
  });

  test('у каждого навыка — значок, у каждой поры — вид, у каждого характера — место глаз; файлы на месте', () => {
    const root = path.join(__dirname, '..', '..');
    for (const skill of Object.keys(SKILLS)) {
      const [dir, name] = SKILL_ART[skill] || [];
      expect([skill, fs.existsSync(path.join(root, dir === 'ui' ? 'web/public/ui' : 'src/images/map', `${name}.png`))]).toEqual([skill, true]);
    }
    for (const s of SEASONS) for (const [name] of SEASON_LOOK_CARD[s].decor) expect([name, fs.existsSync(path.join(root, 'src/images/map', `${name}.png`))]).toEqual([name, true]);
    for (const t of TEMPERAMENT_KEYS) expect([t, Boolean(EYES[t])]).toEqual([t, true]);
  });

  test('у каждого изделия-снаряжения — своя картинка', () => {
    const { RECIPES } = require('../../src/constants/recipes');
    const { GEAR } = require('../../src/constants/equipment');
    const made = Object.values(RECIPES).map((r) => r.output).filter((k) => GEAR[k]);
    expect(made.length).toBeGreaterThan(5);
    for (const k of made) expect([k, fs.existsSync(path.join(__dirname, '../../src/images/feed', `item_${k}.png`))]).toEqual([k, true]);
  });

  test('ключ: разные сцены, характеры и здания — разные; одинаковые — один; чужие символы не проходят', () => {
    const hire = { type: 'hire', slime, building: 'smithy' };
    expect(sceneKey(hire)).toBe('scene.hire.smithy.tourist');
    expect(sceneKey({ building: 'smithy', slime: { temperament: 'tourist' }, type: 'hire' })).toBe(sceneKey(hire));
    expect(sceneKey({ ...hire, type: 'fired' })).not.toBe(sceneKey(hire));
    expect(sceneKey({ type: 'war', a, b })).not.toBe(sceneKey({ type: 'war', a: b, b: a }));
    expect(sceneKey({ type: 'craft', item: '../x', slime: null })).toBe('scene.craft.none.none');
  });
});

describe('летопись мира: куда писать', () => {
  const prev = { ...process.env };
  afterEach(() => {
    for (const k of ['WORLD_FEED_CHAT_ID', 'WORLD_FEED_THREAD_RU', 'WORLD_FEED_THREAD_EN', 'BOT_ENV']) {
      if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k];
    }
  });

  test('группа по имени (@AFKSlime) и темы RU/EN; без настройки и при BOT_ENV=test — никуда', () => {
    delete process.env.BOT_ENV;
    process.env.WORLD_FEED_CHAT_ID = '@AFKSlime';
    process.env.WORLD_FEED_THREAD_RU = '4034';
    process.env.WORLD_FEED_THREAD_EN = '4037';
    expect(worldFeed.feedTargets()).toEqual([
      { lang: 'ru', thread: 4034, chatId: 0, chat: '@AFKSlime' },
      { lang: 'en', thread: 4037, chatId: 0, chat: '@AFKSlime' }
    ]);
    process.env.WORLD_FEED_CHAT_ID = 'AFKSlime';
    expect(worldFeed.feedTargets()[0].chat).toBe('@AFKSlime');
    process.env.WORLD_FEED_CHAT_ID = '-100123';
    expect(worldFeed.feedTargets()[0]).toMatchObject({ chatId: -100123, chat: null });
    process.env.BOT_ENV = 'test';
    expect(worldFeed.feedTargets()).toEqual([]);
    delete process.env.BOT_ENV;
    delete process.env.WORLD_FEED_CHAT_ID;
    expect(worldFeed.feedTargets()).toEqual([]);
  });
});

describe('летопись мира: страна на территории (GDD §8.2.3)', () => {
  const { parseChronicleArgs } = require('../../src/services/adminChronicleService');
  const payload = {
    key: 'feed.site_started', section: 'build', params: { house: 'Бульки' }, keys: { kind: 'building.smithy' },
    localized: { territory: { ru: 'Луг', en: 'Meadow' } }
  };

  test('приписка страны — после территории, на языке темы', () => {
    const realmAt = { key: 'chronicle.in_realm', params: { realm: 'Студень' } };
    expect(renderFeed({ ...payload, params: { ...payload.params, realm_at: realmAt }, lang: 'ru' }).split('\n')[1])
      .toBe('🏗 Род <b>Бульки</b> заложил постройку «Кузница» в «Луг» (страна «Студень»).');
    expect(renderFeed({ ...payload, params: { ...payload.params, realm_at: realmAt }, lang: 'en' })).toContain('in “Meadow” (realm “Студень”).');
  });

  test('регрессия: старое сообщение без приписки — без «{{realm_at}}»', () => {
    const line = renderFeed({ ...payload, lang: 'ru' }).split('\n')[1];
    expect(line).toBe('🏗 Род <b>Бульки</b> заложил постройку «Кузница» в «Луг».');
  });

  test('realmAt: ничья земля, нет места, страна без названия — пусто; с названием — ключ с экранированным именем', async () => {
    const db = (owner, liege = null, realmName = null) => ({
      query: async (sql, args) => {
        if (/FROM territories/.test(sql)) return { rows: [{ owner_house_id: owner }] };
        if (/realm_name/.test(sql)) return { rows: [{ realm_name: realmName }] };
        return { rows: [{ id: args[0], liege_house_id: args[0] === owner ? liege : null }] };
      }
    });
    expect(await worldFeed.realmAt(db(null), { territoryId: 1 })).toBe('');
    expect(await worldFeed.realmAt(db(5), null)).toBe('');
    expect(await worldFeed.realmAt(db(5), { territoryId: 1 })).toBe('');
    expect(await worldFeed.realmAt(db(5, null, 'A<B'), { territoryId: 1 })).toEqual({ key: 'chronicle.in_realm', params: { realm: 'A&lt;B' } });
    expect(await worldFeed.realmAt(db(5, null, 'X'), { houseId: 7 })).toEqual({ key: 'chronicle.in_realm', params: { realm: 'X' } });
  });

  test('/admin_chronicle: пусто — клетка слайма, число — id территории, прочее — синтаксис', () => {
    expect(parseChronicleArgs('')).toEqual({ territoryId: null });
    expect(parseChronicleArgs(undefined)).toEqual({ territoryId: null });
    expect(parseChronicleArgs(' 12 ')).toEqual({ territoryId: 12 });
    expect(parseChronicleArgs('ru')).toBeNull();
    expect(parseChronicleArgs('1 2')).toBeNull();
  });
});
