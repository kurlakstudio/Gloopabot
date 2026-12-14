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
