'use strict';

// Решение владельца 2026-12-14 (GDD §3.9.4): закладываются только усадьба, шалаш, добывающие
// перерабатывающие и фермерские (§3.9.9, §3.9.11, 2026-12-26);
// остальные виды (и улучшения ратуши) перерабатываются — disabled.

const { BUILDINGS } = require('../../src/constants/buildings');
const { quarterKind } = require('../../src/services/landService');
const { buildingLines, processingLines, offLines } = require('../../src/views/guideView');

const t = (key) => key;

describe('постройки на переработке', () => {
  test('закладываются только усадьба, шалаш, добывающие, перерабатывающие и фермерские', () => {
    const open = Object.entries(BUILDINGS).filter(([, d]) => !d.disabled).map(([k]) => k);
    // Улучшения усадьбы (GDD §3.9.3a) — не закладка, а стройка на её клетке.
    expect(open.filter((k) => BUILDINGS[k].upgradeOf)).toEqual(['castle', 'citadel', 'royal_palace']);
    expect(open.filter((k) => !BUILDINGS[k].extract && !BUILDINGS[k].upgradeOf).sort()).toEqual(['coop', 'eatery', 'farm', 'hut', 'manor', 'mint', 'pasture', 'potter_workshop', 'smelter', 'smithy', 'sugar_house', 'weaving']);
    expect(open.filter((k) => BUILDINGS[k].extract)).toHaveLength(12);
  });

  test('выключены склад, мастерские, рынок, доска, библиотека, ратуша и её улучшения', () => {
    for (const k of ['storage', 'tavern', 'tannery', 'market', 'quest_board', 'library',
      'town_hall', 'town_hall_town', 'town_hall_city', 'town_hall_capital']) {
      expect(BUILDINGS[k].disabled).toBe(true);
      expect(quarterKind(k)).toBe(false);
    }
    for (const k of ['farm', 'pasture', 'coop']) expect(quarterKind(k)).toBe(false); // не для кварталов
  });

  test('справочник: выключенные — в «пока не строятся», без строки улучшений ратуши', () => {
    expect(offLines(t)).toContain('building.tannery');
    expect(offLines(t)).toContain('building.town_hall_town');
    const lines = buildingLines(t);
    expect(lines).toContain('building.manor');
    expect(lines).toContain('building.hut');
    expect(lines).not.toContain('building.smithy'); // перерабатывающие — свой раздел
    expect(processingLines(t)).toContain('building.smithy');
    expect(lines).not.toContain('building.tannery');
    expect(lines).not.toContain('guide.b_upgrades');
  });
});
