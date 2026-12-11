const hex = require('../../src/sim/hex');
const { findPath, nearestWhere } = require('../../src/sim/pathfind');
const { stepMinutes, isPassable } = require('../../src/sim/terrain');
const { createRng } = require('../../src/sim/rng');
const { createFakeClock } = require('../../src/sim/clock');

/** Карта из строк: каждая строка — ряд r, символ — колонка q (осевые, без смещения). */
function gridFrom(rows, legend) {
  const map = new Map();
  rows.forEach((line, r) => [...line].forEach((ch, q) => map.set(hex.key(q, r), legend[ch])));
  return (q, r) => map.get(hex.key(q, r)) || null;
}

const L = { '.': 'field', 'g': 'grove', 'm': 'marsh', '~': 'river', '^': 'mountain' };

describe('hex', () => {
  test('у клетки 6 разных соседей на расстоянии 1', () => {
    const ns = hex.neighbors(3, -2);
    expect(new Set(ns.map((n) => hex.key(n.q, n.r))).size).toBe(6);
    ns.forEach((n) => expect(hex.distance({ q: 3, r: -2 }, n)).toBe(1));
  });

  test('дистанция симметрична и считает диагональ', () => {
    expect(hex.distance({ q: 0, r: 0 }, { q: 3, r: -3 })).toBe(3);
    expect(hex.distance({ q: 0, r: 0 }, { q: 2, r: 2 })).toBe(4);
    expect(hex.distance({ q: 2, r: 2 }, { q: 0, r: 0 })).toBe(4);
  });

  test('directionTo обратна neighbor', () => {
    for (const dir of hex.DIRECTION_KEYS) {
      expect(hex.directionTo({ q: 1, r: 1 }, hex.neighbor(1, 1, dir))).toBe(dir);
    }
    expect(hex.directionTo({ q: 0, r: 0 }, { q: 2, r: 0 })).toBeNull();
  });

  test('offset ↔ axial туда и обратно', () => {
    for (let row = -3; row < 4; row++) {
      for (let col = -3; col < 4; col++) {
        const { q, r } = hex.fromOffset(col, row);
        expect(hex.toOffset(q, r)).toEqual({ col, row });
      }
    }
  });
});

describe('terrain', () => {
  test('реки, горы и море непроходимы, остальное проходимо со временем шага', () => {
    expect(isPassable('river')).toBe(false);
    expect(isPassable('mountain')).toBe(false);
    expect(isPassable('sea')).toBe(false);
    expect(stepMinutes('field')).toBe(10);
    expect(stepMinutes('riverbank')).toBe(10);
    expect(stepMinutes('marsh')).toBe(20);
  });

  test('неизвестный ландшафт — ошибка, а не тихий undefined', () => {
    expect(() => isPassable('lava')).toThrow('Unknown terrain');
  });
});

describe('findPath', () => {
  test('прямой путь по полю', () => {
    const at = gridFrom(['.....'], L);
    const res = findPath({ q: 0, r: 0 }, { q: 4, r: 0 }, at);
    expect(res.path).toEqual([{ q: 1, r: 0 }, { q: 2, r: 0 }, { q: 3, r: 0 }, { q: 4, r: 0 }]);
    expect(res.minutes).toBe(40);
  });

  test('обходит реку', () => {
    const at = gridFrom([
      '..~..',
      '..~..',
      '.....'
    ], L);
    const res = findPath({ q: 0, r: 0 }, { q: 4, r: 0 }, at);
    expect(res).not.toBeNull();
    res.path.forEach((c) => expect(at(c.q, c.r)).not.toBe('river'));
  });

  test('выбирает более быстрый, а не более короткий путь', () => {
    // Прямо — через болото (2 × 20), в обход — поля (больше шагов, но быстрее).
    const at = gridFrom([
      '.mm.',
      '....'
    ], L);
    const res = findPath({ q: 0, r: 0 }, { q: 3, r: 0 }, at);
    expect(res.path.some((c) => at(c.q, c.r) === 'marsh')).toBe(false);
  });

  test('нет пути через непроходимую стену', () => {
    const at = gridFrom([
      '.^.',
      '.^.',
      '.^.'
    ], L);
    expect(findPath({ q: 0, r: 0 }, { q: 2, r: 0 }, at)).toBeNull();
  });

  test('цель непроходима — null; цель = старт — пустой путь', () => {
    const at = gridFrom(['.~.'], L);
    expect(findPath({ q: 0, r: 0 }, { q: 1, r: 0 }, at)).toBeNull();
    expect(findPath({ q: 0, r: 0 }, { q: 0, r: 0 }, at)).toEqual({ path: [], minutes: 0 });
  });
});

describe('rng и часы', () => {
  test('одинаковый seed — одинаковая последовательность', () => {
    const a = createRng(42);
    const b = createRng(42);
    expect([a.next(), a.next(), a.int(1, 6)]).toEqual([b.next(), b.next(), b.int(1, 6)]);
  });

  test('weighted не выбирает ключи с нулевым весом', () => {
    const rng = createRng(1);
    for (let i = 0; i < 200; i++) expect(rng.weighted({ a: 1, b: 0 })).toBe('a');
  });

  test('поддельные часы проматываются', () => {
    const clock = createFakeClock('2026-01-01T00:00:00Z');
    clock.advance(10 * 60 * 1000);
    expect(clock.now().toISOString()).toBe('2026-01-01T00:10:00.000Z');
  });
});

describe('nearestWhere (выход из стартовой зоны, GDD §15.5)', () => {
  // Полоса луга q ∈ [-5, 5], r = 0..2; на q = 2 — стена гор, кроме прохода в r = 2.
  const terrainAt = (q, r) => {
    if (q < -5 || q > 5 || r < 0 || r > 2) return null;
    if (q === 2 && r !== 2) return 'mountain';
    return 'meadow';
  };
  test('ищет по числу шагов, в обход непроходимого', () => {
    const goal = (q) => q >= 3;
    const found = nearestWhere({ q: 0, r: 0 }, terrainAt, goal);
    expect(found).toEqual(expect.objectContaining({ steps: expect.any(Number) }));
    expect(found.q).toBeGreaterThanOrEqual(3);
    const path = findPath({ q: 0, r: 0 }, found, terrainAt);
    expect(path.path.length).toBe(found.steps); // клетка достижима ровно за столько шагов
    expect(isPassable(terrainAt(found.q, found.r))).toBe(true);
  });
  test('рядом — 1 шаг; недостижимо — null; стартовая клетка целью не считается', () => {
    expect(nearestWhere({ q: 0, r: 0 }, terrainAt, (q, r) => q === 1 && r === 0)).toEqual({ q: 1, r: 0, steps: 1 });
    expect(nearestWhere({ q: 0, r: 0 }, terrainAt, (q) => q > 10)).toBeNull();
    expect(nearestWhere({ q: 0, r: 0 }, terrainAt, () => true).steps).toBe(1);
  });
  test('непроходимая клетка-цель не подходит', () => {
    expect(nearestWhere({ q: 0, r: 1 }, terrainAt, (q, r) => q === 2 && r === 1)).toBeNull();
  });
});
