'use strict';

// Папирус (GDD §5.1.2, 2026-12-13): книги и библиотека — из папируса, папирус — из тростника;
// лён и полотно — только на одежду.

const { RECIPES } = require('../../src/constants/recipes');
const { ITEM_TYPES } = require('../../src/constants/items');
const { BOOKS } = require('../../src/constants/books');
const { BUILDINGS } = require('../../src/constants/buildings');
const { GEAR } = require('../../src/constants/equipment');
const { guideView } = require('../../src/views/guideView');

describe('папирус', () => {
  test('рецепт: Плотничество, 4 тростника → папирус, 10 мин, без мастерской', () => {
    expect(RECIPES.papyrus).toEqual({ skill: 'carpentry', minutes: 10, inputs: { reed: 4 }, output: 'papyrus' });
    expect(ITEM_TYPES.papyrus).toEqual({ kind: 'resource', weight: 0.2 });
  });

  test('книги и библиотека — из папируса', () => {
    expect(BOOKS.write.cost).toEqual({ papyrus: 3 });
    expect(BOOKS.copy.cost).toEqual({ papyrus: 1 });
    expect(BUILDINGS.library.cost).toEqual({ wood: 40, stone: 30, papyrus: 10 });
  });

  test('полотно идёт только на одежду и её починку (регрессия)', () => {
    expect(RECIPES.linen_cloth.inputs).toEqual({ flax: 4 });
    expect(RECIPES.linen_shirt.inputs).toEqual({ linen_cloth: 2 });
    const users = Object.entries(RECIPES).filter(([, r]) => r.inputs.linen_cloth).map(([k]) => k);
    expect(users).toEqual(['linen_shirt', 'linen_kerchief', 'linen_mittens', 'linen_cloak']);
    const buildings = Object.entries(BUILDINGS).filter(([, b]) => b.cost && b.cost.linen_cloth).map(([k]) => k);
    expect(buildings).toEqual([]);
    expect(GEAR.linen_shirt.repair.material).toBe('linen_cloth');
  });

  test('справочник называет цену книги и рецепт папируса на обоих языках', () => {
    const ru = guideView('ru').find((s) => s.key === 'skills').text;
    const en = guideView('en').find((s) => s.key === 'skills').text;
    expect(ru).toContain('Папирус ×3');
    expect(ru).toContain('Тростник ×4');
    expect(en).toContain('Papyrus ×1');
    expect(en).toContain('Reed ×4');
  });
});
