'use strict';

// Генерация Междуречья по шаблону и seed (техдизайн слоя 1, §6). Чистая функция: без БД.

const hex = require('../sim/hex');
const { createRng } = require('../sim/rng');
const { isPassable } = require('../sim/terrain');
const T = require('./mezhdurechye');
const { territoryName, dominantTerrain } = require('./names');

// Seed выбран так, чтобы вышло ровно 150 территорий (GDD §15.4), районы по 4–8 территорий,
// связные регионы и стартовая зона из 5 территорий вокруг (0, 0).
const DEFAULT_SEED = 1968;

function axialFromGrid(col, row) {
  const a = hex.fromOffset(col, row);
  const c = hex.fromOffset(Math.floor(T.COLS / 2), Math.floor(T.ROWS / 2));
  return { q: a.q - c.q, r: a.r - c.r };
}

/**
 * Плавная извилистая линия: значения в [-1, 1] вдоль t ∈ [0, 1].
 * Две октавы шума по опорным точкам с косинусной интерполяцией.
 */
function wiggleLine(rng, knots) {
  const octave = (n) => Array.from({ length: n + 1 }, () => rng.next() * 2 - 1);
  const coarse = octave(knots);
  const fine = octave(knots * 3);
  const sample = (pts, t) => {
    const x = Math.min(0.999999, Math.max(0, t)) * (pts.length - 1);
    const i = Math.floor(x);
    const f = (1 - Math.cos((x - i) * Math.PI)) / 2;
    return pts[i] * (1 - f) + pts[i + 1] * f;
  };
  return (t) => (sample(coarse, t) * 0.75 + sample(fine, t) * 0.25);
}

/**
 * Шаг 1. Границы и регионы: какая клетка чем является. Карта портретная (GDD §15.4):
 * горы — запад, море — восток, реки — север и юг (за ними клеток пока нет).
 */
function layoutCells(seed) {
  // Отдельный поток случайности для границ — не сдвигает остальную генерацию.
  const borderRng = createRng((seed ^ 0x5bd1e995) >>> 0);
  const W = T.BORDER_WIGGLE;
  const foothillsEdge = wiggleLine(borderRng, W.knots);
  const deltaEdge = wiggleLine(borderRng, W.knots);
  const forestEdge = wiggleLine(borderRng, W.knots);
  const steppeEdge = wiggleLine(borderRng, W.knots);
  // Неровные края гор и моря, мысы — своим потоком случайности.
  const edgeRng = createRng((seed ^ 0x9e3779b9) >>> 0);
  const E = T.EDGE_WIGGLE;
  const mountainEdge = wiggleLine(edgeRng, E.knots);
  const seaEdge = wiggleLine(edgeRng, E.knots);
  const capes = Array.from({ length: T.CAPES.count }, (_, i) => (i + 0.3 + edgeRng.next() * 0.4) / T.CAPES.count);
  const cape = (y) => Math.max(0, ...capes.map((c) => 1 - Math.abs(y - c) / T.CAPES.halfHeight)) * T.CAPES.cols;
  const cells = new Map();
  for (let row = 0; row < T.ROWS; row++) {
    const y = row / (T.ROWS - 1);
    for (let col = 0; col < T.COLS; col++) {
      const x = (col + 0.5 * (row & 1)) / T.COLS;
      const ny = T.northRiverY(x);
      const sy = T.southRiverY(x);
      // За реками — земли будущих биомов: клеток там пока нет.
      if (y < ny - T.RIVER_HALF_HEIGHT || y > sy + T.RIVER_HALF_HEIGHT) continue;
      const { q, r } = axialFromGrid(col, row);
      let terrain = null;
      let region = null;
      const mountainTo = T.MOUNTAIN_COLS + E.mountain * mountainEdge(y);
      if (col < mountainTo) terrain = 'mountain';
      else if (col >= T.SEA_FROM_COL + E.sea * seaEdge(y) - cape(y)) terrain = 'sea';
      else if (Math.abs(y - ny) <= T.RIVER_HALF_HEIGHT || Math.abs(y - sy) <= T.RIVER_HALF_HEIGHT) terrain = 'river';
      else if (col <= T.FOOTHILLS_LAST_COL + W.cols * foothillsEdge(y)) region = 'foothills';
      else if (col >= T.DELTA_FIRST_COL + W.cols * deltaEdge(y)) region = 'delta';
      else if (y < ny + T.RIVERLANDS_WIDTH + W.width * forestEdge(x)) region = 'forest_bank';
      else if (y > sy - T.RIVERLANDS_WIDTH + W.width * steppeEdge(x)) region = 'steppe_bank';
      else region = 'mid';
      cells.set(hex.key(q, r), { q, r, row, col, mountainTo, terrain, region });
    }
  }
  return cells;
}

/** Шаг 2. Ландшафты проходимых клеток: по долям региона, затем сглаживание пятнами. */
function assignTerrain(cells, rng) {
  const byKey = (q, r) => cells.get(hex.key(q, r));
  const regionDef = Object.fromEntries(T.REGIONS.map((r) => [r.key, r]));
  const land = [...cells.values()].filter((c) => c.region);
  const forced = new Set();

  for (const c of land) {
    const nearRiver = hex.neighbors(c.q, c.r).some((n) => byKey(n.q, n.r)?.terrain === 'river');
    const nearSea = hex.neighbors(c.q, c.r).some((n) => byKey(n.q, n.r)?.terrain === 'sea');
    if (nearSea) { c.terrain = 'coast'; forced.add(c); continue; }
    if (nearRiver) { c.terrain = 'riverbank'; forced.add(c); continue; }
    if (c.region === 'foothills' && c.col < c.mountainTo + 2) { c.terrain = 'foothill'; forced.add(c); continue; }
    c.terrain = rng.weighted(regionDef[c.region].terrain);
  }

  // Сухие проходы к морю: через Дельту — полосы луга до побережья (GDD §15.4).
  const deltaRows = [...new Set(land.filter((c) => c.region === 'delta').map((c) => c.row))].sort((a, b) => a - b);
  for (let i = 0; i < T.DRY_PATHS.count && deltaRows.length; i++) {
    const at = deltaRows[Math.floor(((i + 0.5) / T.DRY_PATHS.count) * deltaRows.length)];
    for (const c of land) {
      if (c.region !== 'delta' || (forced.has(c) && c.terrain !== 'coast') || Math.abs(c.row - at) > T.DRY_PATHS.halfRows) continue;
      c.terrain = 'meadow';
      forced.add(c);
    }
  }

  // Сглаживание: клетка с вероятностью перенимает самый частый ландшафт соседей своего региона.
  for (let pass = 0; pass < 2; pass++) {
    for (const c of rng.shuffle(land)) {
      if (forced.has(c) || !rng.chance(0.5)) continue;
      const counts = {};
      for (const n of hex.neighbors(c.q, c.r)) {
        const nc = byKey(n.q, n.r);
        if (!nc || nc.region !== c.region || forced.has(nc)) continue;
        counts[nc.terrain] = (counts[nc.terrain] || 0) + 1;
      }
      const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
      if (best && best[1] >= 3) c.terrain = best[0];
    }
  }
}

/** Шаг 3. Районы: Voronoi по гекс-дистанции к центрам, разнесённым внутри региона. */
function assignDistricts(cells, rng) {
  const districts = [];
  for (const region of T.REGIONS) {
    const regionCells = [...cells.values()].filter((c) => c.region === region.key);
    const centers = [rng.pick(regionCells)];
    while (centers.length < region.districts) {
      // Самая далёкая от уже выбранных центров клетка — центры расходятся равномерно.
      let best = null;
      let bestD = -1;
      for (const c of regionCells) {
        const d = Math.min(...centers.map((k) => hex.distance(c, k)));
        if (d > bestD) { bestD = d; best = c; }
      }
      centers.push(best);
    }
    const nearestCenter = (c) => {
      let best = 0;
      let bestD = Infinity;
      centers.forEach((k, i) => {
        const dist = hex.distance(c, k);
        if (dist < bestD) { bestD = dist; best = i; }
      });
      return best;
    };
    // Релаксация Ллойда: центр переезжает в середину своей области — районы выравниваются.
    for (let iter = 0; iter < 8; iter++) {
      const buckets = centers.map(() => []);
      regionCells.forEach((c) => buckets[nearestCenter(c)].push(c));
      buckets.forEach((b, i) => {
        if (!b.length) return;
        const mq = b.reduce((s, c) => s + c.q, 0) / b.length;
        const mr = b.reduce((s, c) => s + c.r, 0) / b.length;
        centers[i] = b.reduce((best, c) => (Math.hypot(c.q - mq, c.r - mr) < Math.hypot(best.q - mq, best.r - mr) ? c : best));
      });
    }
    centers.forEach((center, i) => {
      const [name_ru, name_en] = T.DISTRICT_NAMES[region.key][i];
      districts.push({ key: `${region.key}_${i + 1}`, region: region.key, name_ru, name_en, center });
    });
    for (const c of regionCells) {
      c.district = `${region.key}_${nearestCenter(c) + 1}`;
    }
  }
  return districts.map(({ center, ...d }) => d);
}

function isConnected(cellList) {
  if (cellList.length === 0) return true;
  const set = new Set(cellList.map((c) => hex.key(c.q, c.r)));
  const seen = new Set([hex.key(cellList[0].q, cellList[0].r)]);
  const stack = [cellList[0]];
  while (stack.length) {
    const c = stack.pop();
    for (const n of hex.neighbors(c.q, c.r)) {
      const k = hex.key(n.q, n.r);
      if (set.has(k) && !seen.has(k)) { seen.add(k); stack.push(n); }
    }
  }
  return seen.size === set.size;
}

/** Шаг 4. Территории: кластеры 5–9 клеток внутри района, растущие по одинаковому ландшафту. */
function assignTerritories(cells, districts, rng) {
  const byKey = (q, r) => cells.get(hex.key(q, r));
  const groups = []; // { district, cells: [] }

  for (const d of districts) {
    const free = new Set([...cells.values()].filter((c) => c.district === d.key).map((c) => hex.key(c.q, c.r)));
    const freeNeighbors = (c) => hex.neighbors(c.q, c.r)
      .map((n) => byKey(n.q, n.r)).filter((n) => n && free.has(hex.key(n.q, n.r)));

    while (free.size) {
      // Начинаем с самой «зажатой» клетки — меньше обрезков по краям.
      const seed = [...free].map((k) => cells.get(k))
        .sort((a, b) => freeNeighbors(a).length - freeNeighbors(b).length || a.r - b.r || a.q - b.q)[0];
      const target = rng.int(T.TERRITORY_SIZE.target.min, T.TERRITORY_SIZE.target.max);
      const group = { district: d.key, cells: [seed] };
      free.delete(hex.key(seed.q, seed.r));
      while (group.cells.length < target) {
        const frontier = [];
        for (const c of group.cells) for (const n of freeNeighbors(c)) frontier.push(n);
        if (!frontier.length) break;
        const same = frontier.filter((n) => n.terrain === seed.terrain);
        const next = rng.pick(same.length ? same : frontier);
        group.cells.push(next);
        free.delete(hex.key(next.q, next.r));
      }
      groups.push(group);
    }
  }

  // Слишком мелкие кластеры: влить в соседа или забрать у соседа клетки.
  const groupOf = new Map();
  const reindex = () => {
    groupOf.clear();
    groups.forEach((g, i) => g.cells.forEach((c) => groupOf.set(hex.key(c.q, c.r), i)));
  };
  const adjacentGroups = (gi) => {
    const out = new Set();
    for (const c of groups[gi].cells) {
      for (const n of hex.neighbors(c.q, c.r)) {
        const ni = groupOf.get(hex.key(n.q, n.r));
        if (ni !== undefined && ni !== gi && groups[ni].district === groups[gi].district) out.add(ni);
      }
    }
    return [...out];
  };

  for (let guard = 0; guard < 500; guard++) {
    reindex();
    const gi = groups.findIndex((g) => g.cells.length > 0 && g.cells.length < T.TERRITORY_SIZE.min);
    if (gi === -1) break;
    const small = groups[gi];
    const neigh = adjacentGroups(gi).sort((a, b) => groups[a].cells.length - groups[b].cells.length);
    const mergeInto = neigh.find((ni) => groups[ni].cells.length + small.cells.length <= T.TERRITORY_SIZE.max);
    if (mergeInto !== undefined) {
      groups[mergeInto].cells.push(...small.cells);
      small.cells = [];
      continue;
    }
    // Забираем у соседа пограничную клетку, не разрывая его.
    let stolen = false;
    for (const ni of neigh.reverse()) {
      const donor = groups[ni];
      if (donor.cells.length <= T.TERRITORY_SIZE.min) continue;
      const border = donor.cells.filter((c) => hex.neighbors(c.q, c.r)
        .some((n) => groupOf.get(hex.key(n.q, n.r)) === gi));
      for (const c of border) {
        const rest = donor.cells.filter((x) => x !== c);
        if (isConnected(rest)) {
          donor.cells = rest;
          small.cells.push(c);
          stolen = true;
          break;
        }
      }
      if (stolen) break;
    }
    if (!stolen) {
      // Последний шанс: влить в самого маленького соседа даже сверх максимума.
      if (!neigh.length) break;
      groups[neigh[neigh.length - 1]].cells.push(...small.cells);
      small.cells = [];
    }
  }

  return groups.filter((g) => g.cells.length > 0);
}

/**
 * Шаг 5. Ландшафт стартовой зоны — по темам территорий (T.STARTER_THEMES).
 * Территории зоны упорядочены по ключу, чтобы темы раздавались детерминированно.
 * Береговые клетки (riverbank, coast) не трогаем.
 */
function themeStarterZone(groups, isStarter, seed) {
  const rng = createRng((seed ^ 0x1b873593) >>> 0);
  const starter = groups.filter(isStarter);
  starter.forEach((g, i) => {
    const theme = T.STARTER_THEMES[i % T.STARTER_THEMES.length];
    for (const c of g.cells) {
      if (c.terrain === 'riverbank' || c.terrain === 'coast') continue;
      c.terrain = rng.next() < T.STARTER_MAIN_SHARE
        ? theme.main
        : rng.weighted({ [theme.main]: 0.0001, ...theme.mix });
    }
  });
}

/**
 * Сгенерировать Междуречье.
 * @returns {{biome, regions, districts, territories, cells}} cells: {q, r, terrain, territoryKey|null}
 */
function generateMezhdurechye(seed = DEFAULT_SEED) {
  const rng = createRng(seed);
  const cells = layoutCells(seed);
  assignTerrain(cells, rng);
  const districts = assignDistricts(cells, rng);
  const groups = assignTerritories(cells, districts, rng);
  const centerOf = (g) => ({
    q: Math.round(g.cells.reduce((s, c) => s + c.q, 0) / g.cells.length),
    r: Math.round(g.cells.reduce((s, c) => s + c.r, 0) / g.cells.length)
  });
  const isStarter = (g) => hex.distance(centerOf(g), { q: 0, r: 0 }) <= T.STARTER_ZONE_RADIUS;
  themeStarterZone(groups, isStarter, seed);
  // Имена — отдельным потоком случайности: не сдвигают остальную генерацию.
  const nameRng = createRng((seed ^ 0x27d4eb2d) >>> 0);
  const usedNames = new Set();

  const territories = groups.map((g, i) => {
    const key = `t${String(i + 1).padStart(3, '0')}`;
    const name = territoryName(nameRng, dominantTerrain(g.cells), usedNames);
    g.cells.forEach((c) => { c.territoryKey = key; });
    return {
      key,
      district: g.district,
      name_ru: name.name_ru,
      name_en: name.name_en,
      is_starter_zone: isStarter(g),
      cellCount: g.cells.length
    };
  });

  return {
    seed,
    biome: T.BIOME,
    regions: T.REGIONS.map(({ key, name_ru, name_en }) => ({ key, name_ru, name_en })),
    districts,
    territories,
    cells: [...cells.values()].map((c) => ({
      q: c.q, r: c.r, terrain: c.terrain,
      territoryKey: isPassable(c.terrain) ? c.territoryKey : null
    }))
  };
}

module.exports = { generateMezhdurechye, DEFAULT_SEED, isConnected };
