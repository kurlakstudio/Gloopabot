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
    expect(text).toContain('👑 рейд: «Вожак стаи» повержен, награда — 🥩 Мясо ×4');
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
    ...['sow', 'water', 'harvest'].map((op) => ({ type: 'farm.done', params: { op, quantity: 3 } })),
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
    const bare = renderMessage({ key: 'build.done', localized: { territory: { ru: 'Луг' } }, keys: { kind: 'building.mint' }, params: {}, joke: { key: 'journal.build_complete_mint', i: 0 } }, 'ru');
    expect(bare).not.toContain('<i></i>');
    expect(bare).not.toContain('{{');
  });
});

