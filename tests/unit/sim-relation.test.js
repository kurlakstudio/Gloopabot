'use strict';

// Отношение рода к роду — цвет слайма на картах (GDD §15.5 «Цвета слаймов»).

const fs = require('fs');
const path = require('path');
const { houseRelation, slimeRelation, slimeAsset, pairKey, DOTS } = require('../../src/sim/relation');
const { TEMPERAMENT_KEYS } = require('../../src/constants/autoplay');

// 1 — правитель, вассалы 2 → 3; 5 — правитель, вассал 6; 7 и 8 — сами по себе.
const data = (extra = {}) => ({
  liege: new Map([[1, null], [2, 1], [3, 2], [5, null], [6, 5], [7, null], [8, null]]), allies: new Set(), enemies: new Set(), ...extra
});

describe('отношение родов', () => {
  test('свой род; своя страна — общий правитель на любой глубине; остальные — посторонние', () => {
    expect(houseRelation(3, 3, data())).toBe('own');
    expect(houseRelation(3, 1, data())).toBe('ally');
    expect(houseRelation(1, 3, data())).toBe('ally');
    expect(houseRelation(3, 6, data())).toBe('stranger');
    expect(houseRelation(7, 8, data())).toBe('stranger');
  });

  test('союз родов и союз правителей; союз чужого вассала страну не роднит', () => {
    expect(houseRelation(7, 8, data({ allies: new Set([pairKey(8, 7)]) }))).toBe('ally');
    expect(houseRelation(3, 6, data({ allies: new Set([pairKey(1, 5)]) }))).toBe('ally');
    expect(houseRelation(3, 5, data({ allies: new Set([pairKey(2, 6)]) }))).toBe('stranger');
  });

  test('война важнее страны и союза; преступник — враг, но не свой', () => {
    expect(houseRelation(2, 1, data({ enemies: new Set([1]) }))).toBe('enemy');
    expect(houseRelation(7, 8, data({ enemies: new Set([8]), allies: new Set([pairKey(7, 8)]) }))).toBe('enemy');
    expect(slimeRelation('ally', true)).toBe('enemy');
    expect(slimeRelation('own', true)).toBe('own');
    expect(slimeRelation('stranger', false)).toBe('stranger');
  });

  test('цикл сюзеренов не вешает расчёт', () => {
    expect(() => houseRelation(1, 9, data({ liege: new Map([[1, 2], [2, 1], [9, null]]) }))).not.toThrow();
  });

  test('картинка есть у каждого характера и отношения', () => {
    const files = [...TEMPERAMENT_KEYS.map((k) => slimeAsset('own', k)), slimeAsset('own', null),
      ...Object.keys(DOTS).filter((k) => k !== 'own').map((k) => slimeAsset(k, 'glutton'))];
    for (const f of files) expect(fs.existsSync(path.join(__dirname, '../../src/images/map', `${f}.png`))).toBe(true);
  });
});
