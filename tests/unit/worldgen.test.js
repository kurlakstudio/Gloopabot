const hex = require('../../src/sim/hex');
const { isPassable } = require('../../src/sim/terrain');
const { generateMezhdurechye, DEFAULT_SEED, isConnected } = require('../../src/worldgen/generate');

describe('генерация Междуречья (техдизайн слоя 1, §6)', () => {
  const world = generateMezhdurechye(DEFAULT_SEED);
  const cellAt = new Map(world.cells.map((c) => [hex.key(c.q, c.r), c]));
  const passable = world.cells.filter((c) => isPassable(c.terrain));

  test('детерминизм: один seed — один мир', () => {
    const again = generateMezhdurechye(DEFAULT_SEED);
    expect(again.cells).toEqual(world.cells);
    expect(again.territories).toEqual(world.territories);
  });

  test('другой seed — другой мир', () => {
    const other = generateMezhdurechye(DEFAULT_SEED + 1);
    expect(other.cells).not.toEqual(world.cells);
  });

  test('ровно 150 территорий, 5 регионов, 25 районов (GDD §15.4)', () => {
    expect(world.territories.length).toBe(150);
    expect(world.regions).toHaveLength(5);
    expect(world.districts).toHaveLength(25);
  });

  test('каждая проходимая клетка в территории, непроходимая — нет', () => {
    for (const c of world.cells) {
      if (isPassable(c.terrain)) expect(c.territoryKey).toBeTruthy();
      else expect(c.territoryKey).toBeNull();
    }
  });

  test('территории связны и размером 5–9 клеток', () => {
    for (const t of world.territories) {
      const cells = world.cells.filter((c) => c.territoryKey === t.key);
      expect(cells.length).toBe(t.cellCount);
      expect(cells.length).toBeGreaterThanOrEqual(5);
      expect(cells.length).toBeLessThanOrEqual(9);
      expect(isConnected(cells)).toBe(true);
    }
  });

  test('районы связны и содержат 4–8 территорий', () => {
    for (const d of world.districts) {
      const ts = world.territories.filter((t) => t.district === d.key);
      expect(ts.length).toBeGreaterThanOrEqual(4);
      expect(ts.length).toBeLessThanOrEqual(8);
      const keys = new Set(ts.map((t) => t.key));
      expect(isConnected(world.cells.filter((c) => keys.has(c.territoryKey)))).toBe(true);
    }
  });

  test('регионы связны, а границы между ними не прямые', () => {
    const tByKey = new Map(world.territories.map((t) => [t.key, t]));
    const regionOf = (c) => tByKey.get(c.territoryKey).district.split('_')[0];
    const land = world.cells.filter((c) => c.territoryKey);
    for (const r of world.regions) {
      expect(isConnected(land.filter((c) => regionOf(c) === r.key))).toBe(true);
    }
    // Нижний край Предгорий: в разных колонках он на разной широте.
    const northRows = new Set();
    const byCol = new Map();
    for (const c of land.filter((x) => regionOf(x) === 'north')) {
      const col = hex.toOffset(c.q, c.r).col;
      byCol.set(col, Math.max(byCol.get(col) ?? -Infinity, c.r));
    }
    byCol.forEach((r) => northRows.add(r));
    expect(northRows.size).toBeGreaterThanOrEqual(3);
  });

  test('у территорий собственные имена: уникальные на обоих языках, без номеров', () => {
    const ru = world.territories.map((t) => t.name_ru);
    const en = world.territories.map((t) => t.name_en);
    expect(new Set(ru).size).toBe(ru.length);
    expect(new Set(en).size).toBe(en.length);
    for (const name of [...ru, ...en]) {
      expect(name).not.toMatch(/·|\d/);
      expect(name.split(' ').length).toBeGreaterThanOrEqual(2);
    }
  });

  test('из центра (стартовая зона) достижима любая проходимая клетка', () => {
    expect(isPassable(cellAt.get(hex.key(0, 0)).terrain)).toBe(true);
    const seen = new Set([hex.key(0, 0)]);
    const stack = [{ q: 0, r: 0 }];
    while (stack.length) {
      const c = stack.pop();
      for (const n of hex.neighbors(c.q, c.r)) {
        const k = hex.key(n.q, n.r);
        const nc = cellAt.get(k);
        if (nc && isPassable(nc.terrain) && !seen.has(k)) { seen.add(k); stack.push(n); }
      }
    }
    expect(seen.size).toBe(passable.length);
  });

  test('реки, горы и море окружают проходимую землю: за край карты не выйти', () => {
    for (const c of passable) {
      for (const n of hex.neighbors(c.q, c.r)) {
        expect(cellAt.has(hex.key(n.q, n.r))).toBe(true);
      }
    }
  });

  test('в стартовой зоне смесь ландшафтов: луг, роща, поле, пойма; поле не больше 40 %', () => {
    const starterKeys = new Set(world.territories.filter((t) => t.is_starter_zone).map((t) => t.key));
    const counts = {};
    let total = 0;
    for (const c of world.cells) {
      if (!starterKeys.has(c.territoryKey)) continue;
      counts[c.terrain] = (counts[c.terrain] || 0) + 1;
      total++;
    }
    expect(counts.meadow).toBeGreaterThanOrEqual(3);
    expect(counts.grove).toBeGreaterThanOrEqual(3);
    expect(counts.field).toBeGreaterThanOrEqual(3);
    expect(counts.floodplain).toBeGreaterThanOrEqual(1);
    expect(counts.field / total).toBeLessThanOrEqual(0.4);
  });

  test('стартовая зона — несколько территорий в Срединных полях', () => {
    const starter = world.territories.filter((t) => t.is_starter_zone);
    expect(starter.length).toBeGreaterThanOrEqual(1);
    expect(starter.length).toBeLessThanOrEqual(8);
    starter.forEach((t) => expect(t.district.startsWith('mid_')).toBe(true));
    const center = cellAt.get(hex.key(0, 0));
    expect(starter.map((t) => t.key)).toContain(center.territoryKey);
  });

  test('руда (холмы и предгорья) — прежде всего на севере', () => {
    const rows = passable.filter((c) => c.terrain === 'foothill');
    expect(rows.length).toBeGreaterThan(0);
    rows.forEach((c) => expect(c.r).toBeLessThan(0));
  });
});
