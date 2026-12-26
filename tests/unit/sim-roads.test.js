// Мощёные дороги (GDD §3.9.10): ребро, цена, время шага, поиск пути, сцена карты.

const hex = require('../../src/sim/hex');
const { edgeKey, roadFactor, roadCost } = require('../../src/sim/roads');
const { findPath } = require('../../src/sim/pathfind');
const { planMove, advanceMove } = require('../../src/sim/movement');
const { stepMinutes } = require('../../src/sim/terrain');
const { createRng } = require('../../src/sim/rng');
const { buildMapScene, sceneSignature } = require('../../src/services/mapScene');

const O = { q: 0, r: 0 };
const E1 = { q: 1, r: 0 };
const field = (q, r) => (Math.abs(q) <= 6 && Math.abs(r) <= 6 ? 'field' : null);

describe('мощёные дороги — правила', () => {
  test('ребро одно в обе стороны, дальше клетки не путается', () => {
    for (const n of hex.neighbors(3, -2)) expect(edgeKey({ q: 3, r: -2 }, n)).toBe(edgeKey(n, { q: 3, r: -2 }));
    expect(new Set(hex.neighbors(0, 0).map((n) => edgeKey(O, n))).size).toBe(6);
    const roads = new Set([edgeKey(O, E1)]);
    expect([roadFactor(roads, O, E1), roadFactor(roads, E1, O), roadFactor(roads, E1, { q: 2, r: 0 }), roadFactor(null, O, E1)]).toEqual([0.5, 0.5, 1, 1]);
  });

  test('содержание — только камень (решение владельца 2026-12-26)', () => {
    expect(require('../../src/constants/roads').ROADS.upkeep).toEqual({ stone: 1 });
  });

  test('починка — половина цены, ломать — даром', () => {
    expect([roadCost('build'), roadCost('repair'), roadCost('break')]).toEqual([{ stone: 6, wood: 4 }, { stone: 3, wood: 2 }, {}]);
  });

  test('шаг по дороге вдвое короче: и первый, и следующий; без дорог — как раньше', () => {
    const to = { q: 2, r: 0 };
    const roads = new Set([edgeKey(O, E1), edgeKey(E1, to)]);
    const slow = planMove(O, to, field);
    const fast = planMove(O, to, field, 1, roads);
    expect(slow.activity.totalMinutes).toBe(20);
    expect(fast.activity.totalMinutes).toBe(10);
    expect(fast.firstStepMs).toBe(slow.firstStepMs / 2);
    expect(advanceMove(fast.activity, field, 1, roads).nextStepMs).toBe(advanceMove(fast.activity, field).nextStepMs / 2);
  });

  test('путь сворачивает на дорогу в обход и остаётся кратчайшим на случайных картах', () => {
    const rng = createRng(7);
    const kinds = ['field', 'field', 'grove', 'hill', 'marsh', 'river'];
    for (let round = 0; round < 40; round++) {
      const map = new Map();
      for (let q = 0; q < 8; q++) for (let r = 0; r < 8; r++) map.set(hex.key(q, r), kinds[Math.floor(rng.next() * kinds.length)]);
      const from = { q: 0, r: 0 };
      const to = { q: 7, r: 7 };
      map.set('0,0', 'field'); map.set('7,7', 'field');
      const at = (q, r) => map.get(hex.key(q, r)) || null;
      const roads = new Set();
      for (let i = 0; i < 25; i++) {
        const a = { q: Math.floor(rng.next() * 8), r: Math.floor(rng.next() * 8) };
        roads.add(edgeKey(a, hex.neighbors(a.q, a.r)[Math.floor(rng.next() * 6)]));
      }
      // Эталон — Беллман — Форд по всем клеткам.
      const best = new Map([['0,0', 0]]);
      for (let changed = true; changed;) {
        changed = false;
        for (const [k, g] of [...best]) {
          const c = hex.parseKey(k);
          for (const n of hex.neighbors(c.q, c.r)) {
            const t = at(n.q, n.r);
            if (!t || t === 'river') continue;
            const ng = g + stepMinutes(t) * roadFactor(roads, c, n);
            const nk = hex.key(n.q, n.r);
            if (ng < (best.get(nk) ?? Infinity)) { best.set(nk, ng); changed = true; }
          }
        }
      }
      expect(findPath(from, to, at, { roads })?.minutes).toBe(best.get('7,7'));
    }
  });
});

describe('мощёные дороги на карте', () => {
  const cells = [];
  for (let q = -1; q <= 1; q++) for (let r = -1; r <= 1; r++) if (hex.distance(O, { q, r }) <= 1) cells.push({ q, r, terrain: 'field', territory_id: 1, resources: [], monsters: [] });
  const scene = (roads) => buildMapScene({ center: O, self: { id: 1, house_id: 1 }, cells, buildings: [], slimes: [], roads, lang: 'ru', now: new Date('2026-12-26T12:00:00Z') });

  test('две половины сходятся на ребре; за островом не рисуется; подпись сцены меняется', () => {
    const s = scene([{ a: O, b: E1, broken: false }]);
    expect(s.roads.map((x) => x.dir).sort()).toEqual(['e', 'w']);
    const [a, b] = s.roads.map((x) => x.points[x.points.length - 1]);
    expect(a.x).toBeCloseTo(b.x);
    expect(scene([{ a: E1, b: { q: 9, r: 0 }, broken: false }]).roads).toEqual([]);
    const sigs = [undefined, [{ a: O, b: E1, broken: false }], [{ a: O, b: E1, broken: true }], [{ a: O, b: E1, broken: false, building: true }]].map((r) => sceneSignature(scene(r)));
    expect(new Set(sigs).size).toBe(4);
  });

  test('строящаяся — из занятия слайма: одна на двоих, рядом с готовой, не дальше радиуса', async () => {
    const repo = require('../../src/repositories/roads');
    const { forMap } = require('../../src/services/roadService');
    const spies = [
      jest.spyOn(repo, 'listAround').mockResolvedValue([{ aq: 0, ar: 0, bq: 0, br: 1, status: 'broken', house_id: 7 }]),
      jest.spyOn(repo, 'listBuildersAround').mockResolvedValue([
        { id: 1, q: 1, r: 0, dir: 'w', house_id: 5 }, { id: 2, q: 0, r: 0, dir: 'e', house_id: 5 }, // одно ребро с двух концов
        { id: 3, q: 0, r: 0, dir: hex.directionTo(O, { q: 0, r: 1 }), house_id: 5 },                  // уже есть в таблице
        { id: 4, q: 3, r: 0, dir: 'e', house_id: 5 }                                                  // за краем карты
      ])
    ];
    try {
      expect(await forMap({}, O, 2)).toEqual([
        { a: O, b: { q: 0, r: 1 }, broken: true, building: false, house_id: 7 },
        { a: O, b: E1, broken: false, building: true, house_id: 5 }
      ]);
    } finally { spies.forEach((s) => s.mockRestore()); }
  });
});
