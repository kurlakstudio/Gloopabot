const digest = require('../../src/sim/digest');
const { translate } = require('../../src/locales');
const { telegramHtmlError } = require('../utils/telegram-html');

const t = (key, params) => translate('ru', key, params);
const variants = (key) => translate('ru', `journal.${key}`);
const zero = () => 0;

describe('расписание сводок (техдизайн слоя 4, §3)', () => {
  test('2 раза в день: ближайшие 09:00 и 21:00 по местному времени (UTC+3)', () => {
    // 05:00 UTC = 08:00 МСК → следующая 09:00 МСК = 06:00 UTC.
    expect(digest.nextDigestAt(new Date('2026-12-08T05:00:00Z'), 180, 2, zero).toISOString()).toBe('2026-12-08T06:00:00.000Z');
    // 19:00 UTC = 22:00 МСК → завтра 09:00 МСК.
    expect(digest.nextDigestAt(new Date('2026-12-08T19:00:00Z'), 180, 2, zero).toISOString()).toBe('2026-12-09T06:00:00.000Z');
  });

  test('разброс до 20 минут; «только по запросу» — расписания нет', () => {
    const at = digest.nextDigestAt(new Date('2026-12-08T05:00:00Z'), 180, 2, () => 0.999);
    expect(at.toISOString()).toBe('2026-12-08T06:20:00.000Z');
    expect(digest.nextDigestAt(new Date('2026-12-08T05:00:00Z'), 180, 0)).toBeNull();
  });

  test('часовой пояс по умолчанию — по языку; явный важнее', () => {
    expect(digest.tzOffset({ language: 'ru', timezone_offset: null })).toBe(180);
    expect(digest.tzOffset({ language: 'en', timezone_offset: null })).toBe(0);
    expect(digest.tzOffset({ language: 'ru', timezone_offset: -300 })).toBe(-300);
  });
});

describe('тихие часы и категории (§5)', () => {
  test('тихие часы через полночь, 23–08 по МСК', () => {
    const dnd = { enabled: true, start: 23, end: 8 };
    expect(digest.inQuietHours(new Date('2026-12-08T21:00:00Z'), 180, dnd)).toBe(true);  // 00:00 МСК
    expect(digest.inQuietHours(new Date('2026-12-08T06:00:00Z'), 180, dnd)).toBe(false); // 09:00 МСК
    expect(digest.inQuietHours(new Date('2026-12-08T21:00:00Z'), 180, { ...dnd, enabled: false })).toBe(false);
  });

  test('категории уведомлений', () => {
    expect(digest.alertCategory('fight.dead_afk', 'text')).toBe('death');
    expect(digest.alertCategory('afk.fail_not_here', 'text')).toBe('afk');
    expect(digest.alertCategory('skill.mastered', 'text')).toBe('mastery');
    expect(digest.alertCategory('gather.success', 'text')).toBe('results');
    expect(digest.alertCategory('digest', 'digest')).toBeNull();
  });
});

describe('сборка сводки (§3–§4)', () => {
  const slimes = [{ id: 1, name: 'Липкий Буль 4821' }, { id: 2, name: 'Тихий <b>' }];
  const entries = [
    { slime_id: 1, type: 'gather.success', params: { resource: 'berries', quantity: 2 } },
    { slime_id: 1, type: 'gather.success', params: { resource: 'berries', quantity: 1 } },
    { slime_id: 1, type: 'craft.done', params: { recipe: 'flatbread' } },
    { slime_id: 1, type: 'fight.win', params: { monster: 'slug_beetle' } },
    { slime_id: 1, type: 'death', params: { monster: 'steppe_wolf' } },
    { slime_id: 1, type: 'move.arrived', params: {} }
  ];
  const base = {
    t, variants, entries, slimes,
    skillsNow: { 1: [{ skill: 'foraging', practice: 51.4 }] },
    skillsBefore: { 1: { foraging: 42.9 } },
    since: new Date('2026-12-07T18:00:00Z'), now: new Date('2026-12-08T06:00:00Z'), offsetMin: 180, random: zero
  };

  test('итоги, юмор, рост навыков; слаймы без событий пропускаются', () => {
    const { text } = digest.buildDigest(base);
    expect(text).toContain('Утренняя сводка рода');
    expect(text).toContain('с 21:00');
    expect(text).toContain('Ягоды ×3');
    expect(text).toContain('🍳 🫓 Лепёшка ×1'); // еда — «приготовлено», не «смастерено»
    expect(text).not.toContain('смастерил');
    expect(text).toContain('побед: 1');
    expect(text).toContain('гибелей: 1');
    expect(text).toContain('📈 Собирательство 42 → 51');
    expect(text).not.toContain('Тихий'); // у второго слайма событий нет
    expect(telegramHtmlError(text)).toBeNull();
  });

  test('самое важное — первым: гибель раньше победы и сбора; не больше 3 строк юмора', () => {
    const { text } = digest.buildDigest(base);
    const italics = text.match(/<i>[^<]*<\/i>/g);
    expect(italics).toHaveLength(3);
    expect(italics[0]).toMatch(/Степной волк|Степного волка|волк/i);
  });

  test('имена экранируются; пустой период — сводки нет', () => {
    const { text } = digest.buildDigest({
      ...base, entries: [{ slime_id: 2, type: 'sleep.done', params: {} }], skillsNow: {}, skillsBefore: {}
    });
    expect(text).toContain('Тихий &lt;b&gt;');
    expect(telegramHtmlError(text)).toBeNull();
    expect(digest.buildDigest({ ...base, entries: [], skillsNow: {} }).text).toBeNull();
  });

  test('стройка в сводке: заложено, сдано на стройки, сколько строил, достроено', () => {
    const { text } = digest.buildDigest({
      ...base,
      skillsNow: {},
      entries: [
        { slime_id: 1, type: 'build.site', params: { kind: 'hut' } },
        { slime_id: 1, type: 'build.site', params: { kind: 'manor' } },
        { slime_id: 1, type: 'build.delivered', params: { kind: 'manor', moved: { wood: 10, stone: 4 } } },
        { slime_id: 1, type: 'build.delivered', params: { kind: 'manor', moved: { wood: 5 } } },
        { slime_id: 1, type: 'build.step', params: { kind: 'hut', pct: 50 } },
        { slime_id: 1, type: 'build.complete', params: { kind: 'hut', pct: 100 } }
      ]
    });
    expect(text).toContain('🏗 заложено: Шалаш, Усадьба');
    expect(text).toContain('📦 сдано на стройки: 🪵 Древесина ×15, 🪨 Камень ×4');
    expect(text).toContain('🔨 действий строителя: 2');
    expect(text).toContain('🏠 достроено: Шалаш');
    expect(telegramHtmlError(text)).toBeNull();
  });

  test('мир в сводке: истощил запас и разбудил босса, победа в рейде, руины', () => {
    const { text } = digest.buildDigest({
      ...base,
      skillsNow: {},
      entries: [
        { slime_id: 1, type: 'world.depleted', params: { resource: 'herbs', boss: 'thorn_giant' } },
        { slime_id: 1, type: 'raid.win', params: { monster: 'pack_leader', resource: 'game', quantity: 4 } },
        { slime_id: 1, type: 'ruins.win', params: { loot: [] } }
      ]
    });
    expect(text).toContain('🪫 истощил запас «🌿 Травы» — проснулся рейд-босс «Чертополох-великан»');
    expect(text).toContain('👑 рейд: «Вожак стаи» повержен, награда — 🥩 Жёсткое мясо ×4');
    expect(text).toContain('🏚 руины: страж повержен');
    expect(telegramHtmlError(text)).toBeNull();
  });

  test('имя рода — в заголовке сводки', () => {
    expect(digest.buildDigest({ ...base, houseName: 'Сердца <b>' }).text).toContain('Утренняя сводка рода «Сердца &lt;b&gt;»');
  });

  test('недавние варианты шаблонов не повторяются', () => {
    const recent = {};
    const used = new Set();
    for (let i = 0; i < 3; i++) {
      digest.buildDigest({ ...base, entries: [entries[5], { slime_id: 1, type: 'sleep.done', params: {} }], recent, random: Math.random });
      used.add(recent.sleep[recent.sleep.length - 1]);
    }
    expect(used.size).toBe(3);
  });
});

describe('смешные записи журнала (GDD §8.1.3)', () => {
  const { FOOD_POISON } = require('../../src/constants/needs');
  // Пример записи каждого события, у которого есть шутки, — с параметрами, как их пишет игра.
  const samples = [
    ...Object.keys(digest.TEMPLATE_KEY).map((type) => ({ type, params: {
      resource: 'berries', recipe: 'fried_meat', quantity: 2, monster: 'biter_hare', skill: 'foraging', q: 1, r: 2, kind: 'smithy',
      item: 'club', boss: 'pack_leader', victim: 'Буль', with: 'Буль', knowledge: 'big_storage'
    } })),
    ...Object.values(FOOD_POISON.kinds).map((k) => ({ type: 'food.poisoned', params: { food: 'berries', poison: k.key } })),
    ...['sow', 'water', 'harvest', 'feed', 'collect', 'slaughter'].map((op) => ({ type: 'farm.done', params: { op, quantity: 3 } })),
    ...['sweeper', 'healer', 'guard'].map((role) => ({ type: 'settlement.work', params: { role } }))
  ];
  test.each(['ru', 'en'])('у каждого события — варианты (%s), все подстановки заполнены, HTML корректен', (lang) => {
    const t = (k, p) => translate(lang, k, p);
    for (const e of samples) {
      const key = digest.templateKey(e);
      const pool = translate(lang, `journal.${key}`);
      expect(Array.isArray(pool) && pool.length >= 3).toBe(true);
      for (const tpl of pool) {
        const text = digest.fill(tpl, digest.entryParams(t, e, 'Тест'));
        expect(text).not.toMatch(/\{\{|\}\}/);
        expect(telegramHtmlError(text)).toBeNull();
      }
    }
  });

  test('у сбора каждого ресурса — свои шутки (удача и неудача, ru/en, ≥3); неизвестный ресурс — общие', () => {
    const { GATHERABLES } = require('../../src/constants/gathering');
    for (const lang of ['ru', 'en']) {
      for (const res of Object.keys(GATHERABLES)) {
        for (const kind of ['success', 'fail']) {
          const pool = translate(lang, `journal.gather_${kind}_${res}`);
          expect(Array.isArray(pool) && pool.length >= 3).toBe(true);
        }
      }
    }
    const first = (key, e) => digest.fill(translate('ru', `journal.${key}`)[0], digest.entryParams(t, { slime_id: 1, ...e }, 'Липкий Буль 4821'));
    const one = (e) => digest.buildDigest({
      t, variants, entries: [{ slime_id: 1, ...e }], slimes: [{ id: 1, name: 'Липкий Буль 4821' }], skillsNow: {}, skillsBefore: {},
      since: new Date('2026-12-07T18:00:00Z'), now: new Date('2026-12-08T06:00:00Z'), offsetMin: 180, random: zero
    }).text;
    const berry = { type: 'gather.success', params: { resource: 'berries', quantity: 2 } };
    expect(one(berry)).toContain(first('gather_success_berries', berry));
    expect(digest.templateKey({ type: 'gather.fail', params: { resource: 'clay' } })).toBe('gather_fail_clay');
    const dust = { type: 'gather.success', params: { resource: 'moon_dust', quantity: 1 } };
    expect(one(dust)).toContain(first('gather_success', dust));
  });

  test('у стройки каждого здания — свои шутки (шаг ≥4, готово ≥3, ru/en); в сводке и в уведомлениях', () => {
    const { BUILDINGS } = require('../../src/constants/buildings');
    const { renderMessage } = require('../../src/worker/sender');
    const kinds = Object.keys(BUILDINGS).filter((k) => !BUILDINGS[k].disabled && !BUILDINGS[k].upgradeOf);
    for (const lang of ['ru', 'en']) {
      for (const k of kinds) {
        expect(translate(lang, `journal.build_step_${k}`).length).toBeGreaterThanOrEqual(4);
        expect(translate(lang, `journal.build_complete_${k}`).length).toBeGreaterThanOrEqual(3);
        expect(translate(lang, `journal.build_complete_${k}`).join()).not.toContain('{{'); // «готово» — без имени слайма
      }
    }
    // Улучшение ратуши шутит как ратуша; сводка берёт шутку здания.
    expect(digest.templateKey({ type: 'build.step', params: { kind: 'town_hall_city' } })).toBe('build_step_town_hall');
    expect(digest.templateKey({ type: 'build.complete', params: { kind: 'manor' } })).toBe('build_complete_manor');
    // Уведомление о шаге стройки — с шуткой здания, без незаполненных {{…}}.
    const step = renderMessage({
      key: 'build.progress', params: { name: 'Катышек', pct: 3 }, keys: { kind: 'building.manor' },
      joke: { key: 'journal.build_step_manor', fallback: 'journal.build_step', i: 1 }
    }, 'ru');
    expect(step).toContain('Усадьба — 3%');
    expect(step).toContain(translate('ru', 'journal.build_step_manor')[1].replace('{{name}}', 'Катышек'));
    expect(step).not.toContain('{{');
    // Готово — своя шутка; у здания без шуток — без пустой строки.
    const done = renderMessage({ key: 'build.done', localized: { territory: { ru: 'Луг' } }, keys: { kind: 'building.tavern' }, params: {}, joke: { key: 'journal.build_complete_tavern', i: 0 } }, 'ru');
    expect(done).toContain(translate('ru', 'journal.build_complete_tavern')[0]);
    const bare = renderMessage({ key: 'build.done', localized: { territory: { ru: 'Луг' } }, keys: { kind: 'building.house_home' }, params: {}, joke: { key: 'journal.build_complete_house_home', i: 0 } }, 'ru');
    expect(bare).not.toContain('<i></i>');
    expect(bare).not.toContain('{{');
  });
});


describe('работа в сводке (GDD §3.14.6–§3.14.7)', () => {
  const { TEMPERAMENTS } = require('../../src/constants/autoplay');
  const { renderMessage } = require('../../src/worker/sender');
  const base = (entries, slimes = [{ id: 1, name: 'Буль', temperament: 'hamster' }]) => ({
    t, variants, entries, slimes, skillsNow: {}, skillsBefore: {},
    since: new Date('2026-12-07T18:00:00Z'), now: new Date('2026-12-08T06:00:00Z'), offsetMin: 180, random: zero
  });

  test('хозяину — строка «💼 работники»: чужой работник, сделано, оплачено, долг, свалился', () => {
    const w = { coin: 'coin_copper', post: 'smith', name: 'Чужак <i>' };
    const { text } = digest.buildDigest(base([
      { slime_id: 77, type: 'job.worked', params: { ...w, minutes: 240, paid: 8, debt: 0, crafted: { copper_pickaxe: 3 } } },
      { slime_id: 77, type: 'job.worked', params: { ...w, minutes: 90, paid: 3, debt: 4, crafted: { copper_pickaxe: 1 }, collapsed: true } }
    ], []));
    expect(text).toContain('💼 работники:');
    expect(text).toContain('Кузнец Чужак &lt;i&gt; — 5.5 ч');
    expect(text).toContain(`сделано: ${translate('ru', 'item.copper_pickaxe')} ×4`);
    expect(text).toContain(`оплачено: ${translate('ru', 'item.coin_copper')} ×11`);
    expect(text).toContain('долг рода: 4');
    expect(text).toContain('😵 валился с ног');
    expect(telegramHtmlError(text)).toBeNull();
  });

  test('«💼 работники»: добыто работником добывающей постройки и монеты смотрителя (GDD §3.9.4, §3.14.3)', () => {
    const { text } = digest.buildDigest(base([
      { slime_id: 78, type: 'job.worked', params: { coin: 'coin_copper', post: 'stonecutter', name: 'Камушек', minutes: 240, paid: 0, debt: 0, crafted: {}, extracted: { stone: 3 } } },
      { slime_id: 78, type: 'job.worked', params: { coin: 'coin_copper', post: 'stonecutter', name: 'Камушек', minutes: 240, paid: 0, debt: 0, crafted: {}, extracted: { stone: 2 } } },
      { slime_id: 79, type: 'job.worked', params: { coin: 'coin_copper', post: 'warden', name: 'Смотрун', minutes: 240, paid: 0, debt: 0, crafted: {}, extracted: { coin_copper: 1 } } }
    ], []));
    expect(text).toContain(`Каменотёс Камушек — 8 ч; добыто: ${translate('ru', 'item.stone')} ×5`);
    expect(text).toContain(`Смотритель Смотрун — 4 ч; добыто: ${translate('ru', 'item.coin_copper')} ×1`);
    expect(telegramHtmlError(text)).toBeNull();
  });

  test('самоиграйка на смене — шутка своего характера (в сводке и в итоге смены)', () => {
    for (const lang of ['ru', 'en']) {
      expect(translate(lang, 'journal.autoplay_work').length).toBeGreaterThanOrEqual(3);
      for (const k of Object.keys(TEMPERAMENTS)) expect(translate(lang, `journal.autoplay_work_${k}`).length).toBeGreaterThanOrEqual(3);
    }
    const e = { slime_id: 1, type: 'autoplay.work', params: { temperament: 'hamster', kind: 'smithy' } };
    expect(digest.templateKey(e)).toBe('autoplay_work_hamster');
    const { text } = digest.buildDigest(base([e]));
    expect(text).toContain(translate('ru', 'digest.autoplay_hamster'));
    expect(text).toContain('Кузница');
    const msg = renderMessage({
      key: 'job.shift_done', params: { name: 'Буль', hours: 4 }, keys: { post: 'job.post_smith', building: 'building.smithy', kind: 'building.smithy' },
      joke: { key: 'journal.autoplay_work_hamster', fallback: 'journal.autoplay_work', i: 0 }, lines: [{ key: 'job.line_joke' }]
    }, 'ru');
    expect(msg).toContain(translate('ru', 'journal.autoplay_work_hamster')[0].replace('{{name}}', 'Буль').replace('{{kind}}', 'Кузница'));
    expect(msg).not.toContain('{{');
  });
});

describe('шутки боя (GDD §8.1.3): победа — своя у каждого монстра, исходы боя — с шуткой', () => {
  const { MONSTERS } = require('../../src/constants/monsters');
  const { renderFight } = require('../../src/handlers/fight-view');
  const { renderPvp } = require('../../src/handlers/pvp-view');
  const { renderMessage } = require('../../src/worker/sender');
  const first = () => 0;

  test('у каждого монстра — 3+ шутки победы (ru/en), без незаполненных подстановок; детёныш — как взрослый', () => {
    for (const lang of ['ru', 'en']) {
      for (const m of Object.keys(MONSTERS)) {
        const pool = translate(lang, `journal.fight_win_${digest.monsterJokeKind(m)}`);
        expect(Array.isArray(pool) && pool.length >= 3).toBe(true);
        for (const tpl of pool) expect(digest.fill(tpl, { name: 'Буль', monster: 'X' })).not.toMatch(/\{\{|\}\}/);
      }
    }
    expect(digest.monsterJokeKind('old_oak_young')).toBe('old_oak');
    expect(digest.templateKey({ type: 'fight.win', params: { monster: 'slug_beetle' } })).toBe('fight_win_slug_beetle');
  });

  test('кнопка итога: после победы и бегства — «Охотиться ещё», после гибели — «Открыть экран» (пожелание игрока 2026-12-12)', () => {
    const btns = (p) => renderFight(t, { name: 'Б', monster: 'steppe_wolf', lost: [], worn: [], loot: [], ...p }, first)
      .keyboard.inline_keyboard.flat().map((b) => [b.text, b.callback_data]);
    for (const outcome of ['win', 'fled', 'raid_over']) {
      expect(btns({ outcome })).toEqual([[translate('ru', 'fight.btn_hunt_again'), 'a:hunt']]);
    }
    expect(btns({ outcome: 'dead' })).toEqual([[translate('ru', 'slime.btn_open'), 's:open']]);
  });

  test('итог боя: победа — шутка этого монстра; бегство и гибель — свои шутки', () => {
    const round = { slimeAction: 'melee', monsterAction: 'block', damageToMonster: 8, damageToSlime: 2 };
    const win = renderFight(t, { name: 'Воинк', monster: 'slug_beetle', outcome: 'win', round, loot: [{ typeKey: 'chitin', quantity: 1 }] }, first).text;
    expect(win).toContain('🏆 Воинк победил: Жук-слизнеед!');
    expect(win).toContain(`<i>${translate('ru', 'journal.fight_win_slug_beetle')[0].replace('{{name}}', 'Воинк')}</i>`);
    const young = renderFight(t, { name: 'Б', monster: 'old_oak_young', outcome: 'win', loot: [] }, first).text;
    expect(young).toContain(translate('ru', 'journal.fight_win_old_oak')[0].replace('{{name}}', 'Б'));
    const fled = renderFight(t, { name: 'Б', monster: 'steppe_wolf', outcome: 'fled' }, first).text;
    expect(fled.split('\n').pop()).toMatch(/^<i>.+<\/i>$/);
    const dead = renderFight(t, { name: 'Б', monster: 'steppe_wolf', outcome: 'dead', lost: [], worn: [] }, first).text;
    expect(dead).toContain('<i>');
    for (const text of [win, young, fled, dead]) {
      expect(text).not.toMatch(/\{\{|\}\}/);
      expect(telegramHtmlError(text)).toBeNull();
    }
  });

  test('ПК: победа, поражение, бегство — с шуткой; ничья — без', () => {
    const s = { me: 'Буль', them: 'Чужак', myHp: 5, myMax: 50, theirHp: 0, theirMax: 50, round: 3, side: 'a' };
    for (const outcome of ['a_won', 'b_won', 'fled']) {
      const text = renderPvp(t, { ...s, outcome }, first).text;
      expect(text.split('\n').pop()).toMatch(/^<i>.+<\/i>$/);
      expect(text).not.toMatch(/\{\{|\}\}/);
    }
    expect(renderPvp(t, { ...s, outcome: 'draw' }, first).text).not.toContain('<i>');
  });

  test('ПК: ход выбран — без кнопок хода, «ждём соперника», остаток секунд и «Обновить»; не выбран — кнопки хода (регрессия)', () => {
    const s = { me: 'Буль', them: 'Чужак', myHp: 40, myMax: 50, theirHp: 30, theirMax: 50, round: 2, side: 'a' };
    for (const lang of ['ru', 'en']) {
      const tl = (k, p) => translate(lang, k, p);
      const wait = renderPvp(tl, { ...s, myAction: 'ranged', secondsLeft: 17 });
      expect(wait.text).toContain('17');
      expect(wait.text).toContain('💦');
      expect(wait.text).not.toContain(tl('pvp.choose', { round: 2, seconds: 30 }));
      expect(wait.text).not.toMatch(/\{\{|\}\}/);
      expect(wait.keyboard.inline_keyboard.flat().map((b) => b.callback_data)).toEqual(['p:r']);
      const noTimer = renderPvp(tl, { ...s, myAction: 'block', secondsLeft: null });
      expect(noTimer.text).not.toContain(tl('pvp.seconds_left', { seconds: 0 }).slice(0, 3));
      const choose = renderPvp(tl, { ...s, myAction: null });
      expect(choose.text).toContain(tl('pvp.choose', { round: 2, seconds: 30 }));
      expect(choose.keyboard.inline_keyboard.flat().map((b) => b.callback_data)).toEqual(['p:melee', 'p:ranged', 'p:block', 'p:flee']);
    }
  });

  test('мгновенные сообщения: гибель в АФК, «не нашёл зверя», воскрешение, рейд, руины — с шуткой; старые без шутки — без пустой строки', () => {
    const msgs = [
      { key: 'fight.dead_afk', params: { name: 'Б' }, keys: { monster: 'monster.steppe_wolf' }, joke: { key: 'journal.death', i: 1 } },
      { key: 'hunt.miss', params: { name: 'Б' }, keys: { reason: 'hunt.reason_no_game_found' }, joke: { key: 'journal.hunt_miss', i: 2 } },
      { key: 'fight.revived', params: { name: 'Б' }, joke: { key: 'journal.revive', i: 0 } },
      { key: 'raid.victory', params: { name: 'Б', quantity: 3 }, localized: { territory: { ru: 'Луг' } }, keys: { boss: 'monster.pack_leader', monster: 'monster.pack_leader', resource: 'item.meat' }, joke: { key: 'journal.fight_win_pack_leader', fallback: 'journal.fight_win', i: 0 } },
      { key: 'ruins.victory', params: { name: 'Б' }, localized: { territory: { ru: 'Луг' } }, lists: { loot: [] }, joke: { key: 'journal.fight_win_ruin_guardian', i: 0 } }
    ];
    for (const lang of ['ru', 'en']) {
      for (const m of msgs) {
        const text = renderMessage(m, lang);
        expect(text.split('\n').pop()).toMatch(/^<i>.+<\/i>$/);
        expect(text).not.toMatch(/\{\{|\}\}/);
        const old = renderMessage({ ...m, joke: undefined }, lang);
        expect(old).not.toContain('<i></i>');
      }
    }
  });
});
