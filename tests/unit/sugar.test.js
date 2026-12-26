'use strict';

// Сахар (GDD §3.13.4): ресурс из тростника по «Кулинарии»; не еда — указ «Еда» и самоиграйка его не варят.

const { RECIPES } = require('../../src/constants/recipes');
const { ITEM_TYPES, FOODS } = require('../../src/constants/items');
const autoplay = require('../../src/sim/autoplay');
const decreeService = require('../../src/services/decreeService');
const { hasFoodAt } = require('../../src/sim/gathering');
const { translate } = require('../../src/locales');

const w = (over) => ({
  fatigue: 0, hpPct: 100, foodSlots: [], inventory: [], counts: {}, gatherHere: [], steps: [{ q: 1, r: 0 }],
  shelter: null, here: { q: 0, r: 0 }, now: new Date('2026-12-26T12:00:00Z'), nextWanderAt: null, rng: { next: () => 0 }, ...over
});

describe('сахар', () => {
  test('рецепт: Кулинария, 4 тростника и дерево → сахар, 8 мин, без мастерской; ресурс, не еда', () => {
    expect(RECIPES.sugar).toEqual({ skill: 'cooking', minutes: 8, inputs: { reed: 4, wood: 1 }, output: 'sugar' });
    expect(ITEM_TYPES.sugar).toEqual({ kind: 'resource', weight: 0.2 });
    expect(FOODS.sugar).toBeUndefined();
    expect([translate('ru', 'item.sugar'), translate('en', 'item.sugar')]).toEqual(['🍬 Сахар', '🍬 Sugar']);
  });

  test('Обжора не режет тростник и не варит сахар; берег реки едой не стал из-за него', () => {
    expect(autoplay.FOOD_SOURCES.has('reed')).toBe(false);
    expect(autoplay.decideGlutton(w({ counts: { reed: 9, wood: 9 }, gatherHere: ['reed'] })).action.type).toBe('move');
    expect(hasFoodAt('floodplain')).toBe(false);
  });

  test('указ «Еда» — только блюда: прежние остались, сахара нет', () => {
    expect([...decreeService.COOKING].sort()).toEqual(['baked_mushrooms', 'berry_mix', 'flatbread', 'fried_fish']);
    // Блюда трактира (GDD §3.9.9) — только на его клетке: самоиграйка и указ их не берут.
    expect([...autoplay.COOKING].sort()).toEqual(['baked_mushrooms', 'berry_mix', 'flatbread', 'fried_fish', 'fried_meat']);
  });
});
