'use strict';

// Порядок вещей, «лучшее» снаряжение и настоящее время добычи (GDD §3.6.1, §3.13.1–3.13.2) — чистые правила.

const { categoryOf, sortItems, filterCategories } = require('../../src/sim/itemOrder');
const { pickBest, shownDurability } = require('../../src/sim/equipment');
const { gatherPlan, gatherMinutes, successChance, slowKeys } = require('../../src/sim/gathering');
const { pageSuffix, parseTail } = require('../../src/handlers/paging');
const { GATHERABLES } = require('../../src/constants/gathering');
const { ITEM_TYPES } = require('../../src/constants/items');
const { translate } = require('../../src/locales');

const gear = (id, type_key, durability = 30) => ({ id, type_key, durability });

describe('порядок вещей', () => {
  test('категория → название без значка → качество (лучшее выше) → id; исходный список не меняется', () => {
    const list = [
      { id: 1, type_key: 'wood', quality: 1 }, { id: 2, type_key: 'club', quality: 3 }, { id: 3, type_key: 'berries', quality: 1 },
      { id: 4, type_key: 'berries', quality: 4 }, { id: 5, type_key: 'stone', quality: 2 }, { id: 6, type_key: 'book', quality: null }
    ];
    const ru = sortItems(list, (k) => translate('ru', `item.${k}`), 'ru').map((i) => i.id);
    expect(ru).toEqual([4, 3, 2, 1, 5, 6]); // Древесина раньше Камня
    const en = sortItems(list, (k) => translate('en', `item.${k}`), 'en').map((i) => i.id);
    expect(en).toEqual([4, 3, 2, 5, 1, 6]); // Stone раньше Wood
    expect(list[0].id).toBe(1);
  });

  test('категория есть у каждого вида; фильтр — только длинному списку из разных категорий', () => {
    for (const k of Object.keys(ITEM_TYPES)) expect(['food', 'gear', 'raw', 'other']).toContain(categoryOf(k));
    expect([categoryOf('berries'), categoryOf('club'), categoryOf('wood'), categoryOf('book')]).toEqual(['food', 'gear', 'raw', 'other']);
    const nine = Array.from({ length: 9 }, (_, i) => ({ id: i, type_key: 'wood' }));
    expect(filterCategories(nine)).toEqual([]);
    expect(filterCategories([...nine, { id: 9, type_key: 'club' }])).toEqual(['gear', 'raw']);
    expect(filterCategories([{ id: 1, type_key: 'wood' }, { id: 2, type_key: 'club' }])).toEqual([]);
  });

  test('хвост кнопки: страница и категория туда и обратно; старые кнопки — без категории', () => {
    expect(pageSuffix(0, 'food')).toBe(':0f');
    expect(pageSuffix(2, 'raw')).toBe(':2r');
    expect(parseTail('2r')).toEqual({ page: 2, cat: 'raw' });
    expect(parseTail('3')).toEqual({ page: 3, cat: null });
    expect(parseTail(undefined)).toEqual({ page: 0, cat: null });
  });
});

describe('«Надеть лучшее»', () => {
  test('сильнее надетой — меняет, равная — нет; сломанную меняет на целую; сломанное не надевает', () => {
    expect(pickBest([gear(1, 'club')], [gear(2, 'copper_sword'), gear(3, 'club')]).map((i) => i.id)).toEqual([2]);
    expect(pickBest([gear(1, 'club', 5)], [gear(3, 'club', 40)])).toEqual([]);
    expect(pickBest([gear(1, 'copper_sword', 0)], [gear(3, 'club')]).map((i) => i.id)).toEqual([3]);
    expect(pickBest([], [gear(3, 'club', 0)])).toEqual([]);
  });

  test('инструмент: под работу на клетке; иначе — того же навыка, что надет', () => {
    const bag = [gear(2, 'copper_axe'), gear(3, 'stone_pick')];
    expect(pickBest([gear(1, 'stone_axe')], bag, 'mining').map((i) => i.id)).toEqual([3]);
    expect(pickBest([gear(1, 'stone_axe')], bag).map((i) => i.id)).toEqual([2]);
    expect(pickBest([gear(1, 'copper_pick')], bag, 'mining')).toEqual([]);
    expect(pickBest([gear(1, 'stone_axe')], [gear(3, 'stone_pick')])).toEqual([]);
  });

  test('прочность для показа: 0 — только у сломанного', () => {
    expect([shownDurability(0), shownDurability(0.3), shownDurability(35.6), shownDurability(null)]).toEqual([0, 1, 36, null]);
  });
});

describe('gatherPlan — время, шанс и причины', () => {
  const base = { resource: 'stone', equipped: [gear(1, 'stone_pick')], staminaEnough: true, practice: 10 };
  test('всё в порядке — базовое время и причин нет', () => {
    expect(gatherPlan(base)).toEqual({ minutes: GATHERABLES.stone.minutes, chance: successChance(10), slow: [] });
  });
  test('без кирки, без сил и при скудном запасе — множители и причины складываются', () => {
    const p = gatherPlan({ ...base, equipped: [], staminaEnough: false, scarce: { time: 1.6, fail: 0.25 } });
    expect(p.minutes).toBeCloseTo(gatherMinutes({ resource: 'stone', staminaEnough: false, hasTool: false, foodMultiplier: 1 }) * 1.6);
    expect(p.chance).toBeCloseTo(Math.max(0.05, successChance(10) - 0.25));
    expect(p.slow).toEqual(['no_tool', 'no_stamina', 'scarce']);
  });
  test('сломанная кирка — своя причина; у каждой причины есть строка в обеих локалях', () => {
    const p = gatherPlan({ ...base, equipped: [gear(1, 'stone_pick', 0)], worldMultiplier: 1.2, foodMultiplier: 1.5 });
    expect(p.slow).toEqual(['tool_broken', 'weather', 'poison']);
    for (const r of Object.keys(GATHERABLES).filter((k) => GATHERABLES[k].heavy)) {
      for (const key of slowKeys(r, ['no_tool', 'tool_broken', 'no_stamina', 'scarce', 'weather', 'poison'])) {
        for (const lang of ['ru', 'en']) expect(translate(lang, key)).not.toBe(key);
      }
    }
  });
});
