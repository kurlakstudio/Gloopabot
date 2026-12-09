const hex = require('../../src/sim/hex');
const { isPassable } = require('../../src/sim/terrain');
const { generateMezhdurechye, DEFAULT_SEED, isConnected } = require('../../src/worldgen/generate');

describe('генерация Междуречья (техдизайн слоя 1, §6)', () => {
  const world = generateMezhdurechye(DEFAULT_SEED);
  const cellAt = new Map(world.cells.map((c) => [hex.key(c.q, c.r), c]));
  const passable = world.cells.filter((c) => isPassable(c.terrain));
  const tByKey = new Map(world.territories.map((t) => [t.key, t]));
  const dByKey = new Map(world.districts.map((d) => [d.key, d]));
  const regionOf = (c) => dByKey.get(tByKey.get(c.territoryKey).district).region;
  const colOf = (c) => hex.toOffset(c.q, c.r).col;
  const rows = [...new Set(world.cells.map((c) => c.r))].sort((a, b) => a - b);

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
    const land = world.cells.filter((c) => c.territoryKey);
    for (const r of world.regions) {
      expect(isConnected(land.filter((c) => regionOf(c) === r.key))).toBe(true);
    }
    // Восточный край Предгорий: в разных рядах он на разной долготе.
    const byRow = new Map();
    for (const c of land.filter((x) => regionOf(x) === 'foothills')) {
      byRow.set(c.r, Math.max(byRow.get(c.r) ?? -Infinity, hex.toOffset(c.q, c.r).col));
    }
    expect(new Set(byRow.values()).size).toBeGreaterThanOrEqual(3);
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

  test('руда (предгорья) — на западе, у гор', () => {
    const foot = passable.filter((c) => c.terrain === 'foothill');
    expect(foot.length).toBeGreaterThan(0);
    foot.forEach((c) => expect(colOf(c)).toBeLessThan(0));
  });

  test('карта портретная (GDD §15.4): выше, чем шире — даже с учётом гексов (0,866 по высоте)', () => {
    const cols = world.cells.map(colOf);
    const width = Math.max(...cols) - Math.min(...cols) + 1;
    const height = (rows.at(-1) - rows[0] + 1) * 0.866;
    expect(height).toBeGreaterThan(width);
  });

  test('горы — запад, море — восток, реки — север и юг', () => {
    for (const r of rows.slice(3, -3)) {
      const line = world.cells.filter((c) => c.r === r).sort((a, b) => colOf(a) - colOf(b));
      expect(line[0].terrain).toBe('mountain');
      expect(line.at(-1).terrain).toBe('sea');
    }
    const top = world.cells.filter((c) => c.r === rows[0]);
    const bottom = world.cells.filter((c) => c.r === rows.at(-1));
    expect(top.some((c) => c.terrain === 'river')).toBe(true);
    expect(bottom.some((c) => c.terrain === 'river')).toBe(true);
    // Северное поречье (лес) — к северу от центра, Южное (степь) — к югу.
    const meanR = (key) => { const xs = passable.filter((c) => regionOf(c) === key); return xs.reduce((s, c) => s + c.r, 0) / xs.length; };
    expect(meanR('forest_bank')).toBeLessThan(0);
    expect(meanR('steppe_bank')).toBeGreaterThan(0);
    expect(meanR('forest_bank')).toBeLessThan(meanR('mid'));
  });

  test('края неровные: кромка гор и линия моря гуляют, у моря — мысы', () => {
    const edge = (terrain, pick) => rows.slice(3, -3).map((r) => pick(world.cells.filter((c) => c.r === r && c.terrain === terrain).map(colOf)));
    expect(new Set(edge('mountain', (xs) => Math.max(...xs))).size).toBeGreaterThanOrEqual(3);
    const sea = edge('sea', (xs) => Math.min(...xs));
    expect(Math.max(...sea) - Math.min(...sea)).toBeGreaterThanOrEqual(3); // мыс — на 3+ столбца в море
  });

  test('к морю есть сухие выходы: суша у моря без побережья, болота и поймы', () => {
    const atSea = passable.filter((c) => hex.neighbors(c.q, c.r).some((n) => cellAt.get(hex.key(n.q, n.r))?.terrain === 'sea'));
    const dry = atSea.filter((c) => !['coast', 'marsh', 'floodplain'].includes(c.terrain));
    const dryRows = [...new Set(dry.map((c) => c.r))].sort((a, b) => a - b);
    const runs = dryRows.filter((r, i) => i === 0 || r - dryRows[i - 1] > 1).length; // отдельные проходы
    expect(runs).toBeGreaterThanOrEqual(2);
    expect(atSea.filter((c) => c.terrain === 'coast').length).toBeGreaterThan(dry.length); // в остальном — побережье
  });
});
