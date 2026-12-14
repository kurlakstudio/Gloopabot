// Содержание и ремонт построек (GDD §3.9.5): чистые правила repairCost и restoreNeed.
const { repairCost, restoreNeed } = require('../../src/sim/building');
const { BUILDINGS, UPKEEP } = require('../../src/constants/buildings');

describe('ремонт постройки: цена', () => {
  test('50 % ресурсов стройки × доля потерянной прочности, вверх (пример из GDD)', () => {
    expect(UPKEEP.repairShare).toBe(0.5);
    expect(repairCost('manor', 375)).toEqual({ wood: 8, stone: 8, clay: 4 });
    expect(repairCost('manor', 0)).toEqual({ wood: 30, stone: 30, clay: 15 });
    expect(repairCost('manor', 499)).toEqual({ wood: 1, stone: 1, clay: 1 });
  });

  test('полная прочность или не задана — бесплатно', () => {
    expect(repairCost('manor', 500)).toEqual({});
    expect(repairCost('manor', null)).toEqual({});
    expect(repairCost('storage', undefined)).toEqual({});
  });
});

describe('что собирают на постройке', () => {
  test('в запустении — недельное содержание за вычетом сданного', () => {
    const b = { kind: 'manor', status: 'neglected', durability: 375 };
    expect(restoreNeed(b, {})).toEqual({ phase: 'upkeep', total: BUILDINGS.manor.upkeep, need: { wood: 10 } });
    expect(restoreNeed(b, { wood: 4 }).need).toEqual({ wood: 6 });
    expect(restoreNeed(b, { wood: 12 }).need).toEqual({});
  });

  test('работает, прочность не полная — ремонт; полная — ничего', () => {
    expect(restoreNeed({ kind: 'manor', status: 'active', durability: 375 }, { stone: 8 }))
      .toEqual({ phase: 'repair', total: { wood: 8, stone: 8, clay: 4 }, need: { wood: 8, clay: 4 } });
    expect(restoreNeed({ kind: 'manor', status: 'active', durability: 500 })).toBeNull();
  });

  test('стройка, руины, заброшенные и улучшения — не собирают', () => {
    for (const status of ['site', 'ruined', 'abandoned', 'cancelled']) expect(restoreNeed({ kind: 'manor', status, durability: 100 })).toBeNull();
    expect(restoreNeed({ kind: 'manor', status: 'neglected', durability: 100, upgrade_of: 5 })).toBeNull();
    expect(restoreNeed({ kind: 'nope', status: 'active', durability: 1 })).toBeNull();
  });
});
