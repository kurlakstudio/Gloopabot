'use strict';

// Туман войны (GDD §15.6): поле зрения рода — радиус от каждого живого слайма. Без БД.

const { visionOf, VISION_RADIUS, MAX_CHUNK_RADIUS } = require('../../src/views/worldView');
const { sizeOf, fileOf } = require('../../src/web/sprites');
const hex = require('../../src/sim/hex');
const { MAP_RENDER } = require('../../src/constants/map-render');

describe('visionOf', () => {
  test('радиус окрестности экрана «Карта» вокруг каждого живого слайма; погибший не видит', () => {
    expect(VISION_RADIUS).toBe(MAP_RENDER.radius);
    expect(MAX_CHUNK_RADIUS).toBeGreaterThan(VISION_RADIUS);
    const one = visionOf([{ q: 0, r: 0, state: 'alive' }]);
    expect(one.size).toBe(19); // 1 + 6 + 12
    expect(one.has(hex.key(2, -2))).toBe(true);
    expect(one.has(hex.key(3, 0))).toBe(false);
    const two = visionOf([{ q: 0, r: 0, state: 'alive' }, { q: 10, r: 0, state: 'alive' }, { q: 20, r: 0, state: 'dead' }]);
    expect(two.size).toBe(38);
    expect(two.has(hex.key(10, 2))).toBe(true);
    expect(two.has(hex.key(20, 0))).toBe(false);
  });
});

describe('спрайты', () => {
  test('размер — ближайший допустимый не меньше запрошенного; ключ — только из каталога ассетов', () => {
    expect(sizeOf(100)).toBe(128);
    expect(sizeOf(9999)).toBe(512);
    expect(sizeOf('x')).toBe(128);
    expect(fileOf('buildings/manor')).toMatch(/manor\.png$/);
    expect(fileOf('../index')).toBeNull();
    expect(fileOf('buildings/nope')).toBeNull();
  });
});

describe('снос (GDD §3.9.7)', () => {
  const { demolishable, refundOf } = require('../../src/services/demolishService');
  const { DEMOLISH, BUILDINGS } = require('../../src/constants/buildings');

  test('возврат — половина цены вниз; усадьбу, ратушу, стройку, улучшение и разрушенное — не сносить', () => {
    expect(DEMOLISH.refundShare).toBe(0.5);
    expect(refundOf('storage')).toEqual({ wood: Math.floor(BUILDINGS.storage.cost.wood / 2), stone: Math.floor(BUILDINGS.storage.cost.stone / 2) });
    expect(refundOf('hut')).toEqual({ herbs: 15 });
    expect(demolishable({ kind: 'storage', status: 'active' })).toBe(true);
    expect(demolishable({ kind: 'tavern', status: 'neglected' })).toBe(true);
    expect(demolishable({ kind: 'smithy', status: 'abandoned' })).toBe(true);
    expect(demolishable({ kind: 'manor', status: 'active' })).toBe(false);
    expect(demolishable({ kind: 'town_hall', status: 'active' })).toBe(false);
    expect(demolishable({ kind: 'storage', status: 'site' })).toBe(false);
    expect(demolishable({ kind: 'storage', status: 'ruined' })).toBe(false);
    expect(demolishable({ kind: 'storage', status: 'active', upgrade_of: 3 })).toBe(false);
  });
});

describe('значки внимания над слаймом', () => {
  const { slimeAttention } = require('../../src/views/worldView');
  test('погиб, в бою, без сил, без дела; занят или в АФК — без значка', () => {
    expect(slimeAttention({ state: 'dead', activity: { type: 'dead' }, fatigue: 0 })).toEqual(['dead']);
    expect(slimeAttention({ state: 'alive', activity: { type: 'fight' }, fatigue: 0 })).toEqual(['fight']);
    expect(slimeAttention({ state: 'alive', activity: { type: 'pvp' }, fatigue: 0 })).toEqual(['fight']);
    expect(slimeAttention({ state: 'alive', activity: null, fatigue: 100 })).toEqual(['exhausted']);
    expect(slimeAttention({ state: 'alive', activity: null, fatigue: 10, afk: false })).toEqual(['idle']);
    expect(slimeAttention({ state: 'alive', activity: null, fatigue: 10, afk: true })).toEqual([]);
    expect(slimeAttention({ state: 'alive', activity: { type: 'gather' }, fatigue: 10 })).toEqual([]);
  });
});
