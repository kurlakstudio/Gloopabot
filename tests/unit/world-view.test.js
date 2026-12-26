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

test('у каждого значка внимания на карте сайта есть картинка web/public/ui/att/<код>.png', () => {
  const fs = require('fs');
  const path = require('path');
  const web = path.join(__dirname, '../../web');
  const src = fs.readFileSync(path.join(web, 'src/lib/worldRender.ts'), 'utf8');
  const codes = [...src.slice(src.indexOf('export const ATTENTION')).split('};')[0].matchAll(/(\w+): \{ icon/g)].map((m) => m[1]);
  expect(codes).toEqual(expect.arrayContaining(['idle', 'exhausted', 'dead']));
  expect(codes.filter((c) => !fs.existsSync(path.join(web, `public/ui/att/${c}.png`)))).toEqual([]);
});

describe('режим стройки: каталог и кандидаты', () => {
  const { catalog, candidate } = require('../../src/views/buildView');
  const { BUILDINGS } = require('../../src/constants/buildings');

  test('каталог — без выключенных и улучшений; сначала земля (усадьба, шалаш)', () => {
    const kinds = catalog();
    expect(kinds.map((k) => k.kind)).not.toContain('tannery');
    expect(kinds.filter((k) => BUILDINGS[k.kind].upgradeOf)).toEqual([]);
    expect(kinds.slice(0, 2).map((k) => k.kind).sort()).toEqual(['hut', 'manor']);
    expect(kinds.find((k) => k.kind === 'quarry')).toMatchObject({ group: 'extract', cost: BUILDINGS.quarry.cost, builder: BUILDINGS.quarry.builder });
    // Пока перерабатываются (GDD §3.9.4, 2026-12-14): только усадьба, шалаш, добывающие, перерабатывающие (§3.9.9) и фермерские (§3.9.11).
    expect(kinds.filter((k) => !['manor', 'hut'].includes(k.kind) && !BUILDINGS[k.kind].extract).map((k) => k.kind)).toEqual(['smelter', 'potter_workshop', 'smithy', 'weaving', 'sugar_house', 'eatery', 'mint', 'farm', 'pasture', 'coop']);
  });

  test('каталог идёт блоками: земля, добывающие, перерабатывающие, фермерские', () => {
    const groups = catalog().map((k) => k.group);
    expect([...new Set(groups)]).toEqual(['land', 'extract', 'process', 'farm']);
    expect(groups.filter((g, i) => g !== groups[i - 1])).toHaveLength(4); // блоки не перемешаны
    expect(catalog().filter((k) => k.group === 'process').map((k) => k.kind)).toEqual(['smelter', 'potter_workshop', 'smithy', 'weaving', 'sugar_house', 'eatery', 'mint']);
    for (const k of catalog().filter((x) => x.group === 'extract')) expect(BUILDINGS[k.kind].extract).toBeTruthy();
  });

  test('кандидаты по владельцу: усадьба — ничья вне стартовой; шалаш — и в стартовой; постройка — своя', () => {
    const free = { territory_id: 1, owner_house_id: null, is_starter_zone: false };
    const starter = { territory_id: 2, owner_house_id: null, is_starter_zone: true };
    const mine = { territory_id: 3, owner_house_id: 10, is_starter_zone: false };
    const theirs = { territory_id: 4, owner_house_id: 11, is_starter_zone: false };
    expect([free, starter, mine, theirs].map((c) => candidate('manor', c, 10))).toEqual([true, false, true, false]);
    expect([free, starter, mine, theirs].map((c) => candidate('hut', c, 10))).toEqual([true, true, true, false]);
    expect([free, starter, mine, theirs].map((c) => candidate('storage', c, 10))).toEqual([false, false, true, false]);
    expect(candidate('storage', { territory_id: null }, 10)).toBe(false);
    // Плавильня — на любой местности (GDD §3.9.9), но не там, куда слайму не встать.
    expect(candidate('smelter', { ...mine, terrain: 'meadow' }, 10)).toBe(true);
    expect(candidate('smelter', { ...mine, terrain: 'mountain' }, 10)).toBe(false);
  });
});
