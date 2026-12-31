'use strict';

// Карта биома (GDD §15.5): весь биом одной картинкой, без деталей окрестности — ландшафт цветом,
// границы регионов и районов, названия регионов и метка «вы здесь» с рамкой окрестности (радиус,
// который показывает экран «Карта»). Раскладка — чистая (buildBiomeLayout); основа картинки
// рисуется один раз на язык и набор клеток, на запрос дорисовывается только метка.

const hex = require('../sim/hex');
const { MAP_RENDER, AFK_ROUTE } = require('../constants/map-render');
const { RECIPES } = require('../constants/recipes');
const coords = require('../sim/coords');

const SQRT3 = Math.sqrt(3);
const VERTEX_ANGLES = [-90, -30, 30, 90, 150, 210];
// Три направления «вперёд» — каждое общее ребро учитывается один раз.
const FORWARD = { e: [1, 2], se: [2, 3], sw: [3, 4] };

const BIOME_MAP = Object.freeze({
  width: 900,
  pad: 34,          // поля листа
  titleH: 86,       // место под плашку с названием биома
  jpegQuality: 0.9
});

function vertexAt(x, y, s, i) {
  const a = (VERTEX_ANGLES[i] * Math.PI) / 180;
  return [x + s * Math.cos(a), y + s * Math.sin(a)];
}

/**
 * @param {object[]} cells listBiomeCells: q, r, terrain, district_id, region_id, region_ru/en, biome_ru/en
 * @param {string} lang
 */
function buildBiomeLayout(cells, lang = 'ru', { starterLabel = '', frame = null } = {}) {
  const name = (ru, en) => (lang === 'en' ? (en || ru) : (ru || en)) || '';
  const unit = cells.map((c) => ({ c, ux: SQRT3 * (c.q + c.r / 2), uy: 1.5 * c.r }));
  const minX = Math.min(...unit.map((u) => u.ux));
  const maxX = Math.max(...unit.map((u) => u.ux));
  const minY = Math.min(...unit.map((u) => u.uy));
  const maxY = Math.max(...unit.map((u) => u.uy));
  const { width: W, pad, titleH } = BIOME_MAP;
  // frame — готовый масштаб и сдвиг (карта района), без него весь набор клеток — в ширину листа.
  const size = frame ? frame.size : (W - 2 * pad) / (maxX - minX + SQRT3);
  const height = frame ? frame.height : Math.round(titleH + (maxY - minY + 2) * size + pad);
  const ox = frame ? frame.ox : pad + (SQRT3 / 2) * size - minX * size;
  const oy = frame ? frame.oy : titleH + size - minY * size;

  const out = unit.map(({ c, ux, uy }) => ({
    q: c.q, r: c.r, terrain: c.terrain, regionId: c.region_id ?? null, districtId: c.district_id ?? null,
    territoryId: c.territory_id ?? null, starter: !!c.starter,
    x: ox + ux * size, y: oy + uy * size
  }));
  const at = new Map(out.map((t) => [hex.key(t.q, t.r), t]));

  // Рёбра: граница региона, граница района, край мира.
  const regionEdges = [];
  const districtEdges = [];
  const coastEdges = [];
  const starterEdges = [];
  for (const t of out) {
    for (const dir of hex.DIRECTION_KEYS) {
      const n = hex.neighbor(t.q, t.r, dir);
      const o = at.get(hex.key(n.q, n.r));
      const idx = { ne: [0, 1], e: [1, 2], se: [2, 3], sw: [3, 4], w: [4, 5], nw: [5, 0] }[dir];
      const edge = () => {
        const a = vertexAt(t.x, t.y, size, idx[0]);
        const b = vertexAt(t.x, t.y, size, idx[1]);
        return { x1: a[0], y1: a[1], x2: b[0], y2: b[1] };
      };
      // Граница стартовой зоны — ребро её клетки к клетке вне зоны (или к краю мира).
      if (t.starter && (!o || !o.starter)) starterEdges.push(edge());
      if (!o) { coastEdges.push(edge()); continue; }
      if (!FORWARD[dir]) continue;
      if (t.regionId == null || o.regionId == null) continue;
      if (t.regionId !== o.regionId) regionEdges.push(edge());
      else if (t.districtId != null && o.districtId != null && t.districtId !== o.districtId) districtEdges.push(edge());
    }
  }

  // Подписи регионов — в «центре масс» их клеток, на ближайшей к нему клетке региона.
  const byRegion = new Map();
  for (const c of cells) {
    if (c.region_id == null) continue;
    if (!byRegion.has(c.region_id)) byRegion.set(c.region_id, { text: name(c.region_ru, c.region_en), list: [] });
    byRegion.get(c.region_id).list.push(at.get(hex.key(c.q, c.r)));
  }
  const labels = [...byRegion.entries()].map(([regionId, { text, list }]) => {
    const mx = list.reduce((s, t) => s + t.x, 0) / list.length;
    const my = list.reduce((s, t) => s + t.y, 0) / list.length;
    const best = list.reduce((b, t) => (Math.hypot(t.x - mx, t.y - my) < Math.hypot(b.x - mx, b.y - my) ? t : b));
    return { regionId, text, x: best.x, y: best.y };
  }).sort((a, b) => a.regionId - b.regionId);

  // Стартовая зона: значок со щитом над её «центром масс»; подпись региона рядом — сдвигается вниз.
  const zone = out.filter((t) => t.starter);
  let starter = null;
  if (zone.length) {
    const sx = zone.reduce((sum, t) => sum + t.x, 0) / zone.length;
    // Над верхним краем зоны и над значками рода (слаймы часто стоят в ней — там спавн).
    const sy = Math.min(...zone.map((t) => t.y)) - size - 42;
    starter = { x: sx, y: sy, text: starterLabel };
    for (const l of labels) {
      if (Math.abs(l.x - sx) < 160 && Math.abs(l.y - sy) < 34) l.y = sy + 36;
    }
  }

  const b = cells.find((c) => c.biome_ru || c.biome_en);
  return {
    width: W, height, size, cells: out, regionEdges, districtEdges, coastEdges, starterEdges, starter, labels,
    title: b ? name(b.biome_ru, b.biome_en) : ''
  };
}

// Карта района (GDD §15.5): тот же рисунок, но крупно — клетки вокруг слайма до края листа.
// mark — размер меток (маршруты, булавка): клетка здесь вдвое крупнее, метки — почти прежние.
const AREA_MAP = Object.freeze({ radius: 6, width: BIOME_MAP.width, height: 900, size: 39, mark: 17 });

/** Раскладка карты района: клетки в кадре вокруг center; labels — названия территорий. */
function buildAreaLayout(cells, lang, center, { starterLabel = '' } = {}) {
  const { width: W, height: H, size, mark } = AREA_MAP;
  const ox = W / 2 - SQRT3 * (center.q + center.r / 2) * size;
  const oy = (H + 40) / 2 - 1.5 * center.r * size;
  const inFrame = (x, y, m) => x > -m && x < W + m && y > -m && y < H + m;
  const shown = cells.filter((c) => inFrame(ox + SQRT3 * (c.q + c.r / 2) * size, oy + 1.5 * c.r * size, 2 * size));
  const L = buildBiomeLayout(shown, lang, { starterLabel, frame: { size, height: H, ox, oy } });
  const at = new Map(L.cells.map((t) => [hex.key(t.q, t.r), t]));
  const name = (ru, en) => (lang === 'en' ? (en || ru) : (ru || en)) || '';
  const byTerritory = new Map();
  const territoryEdges = [];
  for (const c of shown) {
    const t = at.get(hex.key(c.q, c.r));
    if (t.territoryId == null) continue;
    for (const [dir, idx] of Object.entries(FORWARD)) {
      const n = hex.neighbor(c.q, c.r, dir);
      const o = at.get(hex.key(n.q, n.r));
      if (!o || o.territoryId === t.territoryId) continue;
      const a = vertexAt(t.x, t.y, size, idx[0]);
      const b = vertexAt(t.x, t.y, size, idx[1]);
      territoryEdges.push({ x1: a[0], y1: a[1], x2: b[0], y2: b[1] });
    }
    if (!inFrame(t.x, t.y, -size)) continue; // название — только если видна хотя бы целая клетка
    if (!byTerritory.has(t.territoryId)) byTerritory.set(t.territoryId, { text: name(c.territory_ru, c.territory_en), list: [] });
    byTerritory.get(t.territoryId).list.push(t);
  }
  const territories = [...byTerritory.entries()].map(([id, { text, list }]) => ({ id, text, cells: list }));
  const here = cells.find((c) => c.q === center.q && c.r === center.r);
  if (L.starter) {
    L.starter.x = Math.min(Math.max(L.starter.x, 170), W - 170);
    L.starter.y = Math.min(Math.max(L.starter.y, 100), H - 40);
  }
  return { ...L, labels: [], territories, territoryEdges, mark, area: true, title: here ? name(here.district_ru, here.district_en) : '' };
}

/** Слой «Звери» (GDD §15.5): значки видов в середине клетки; habitat — Map(ключ клетки → виды). */
function drawHabitat(ctx, layout, habitat, kit) {
  for (const c of layout.cells) {
    const kinds = habitat.get(hex.key(c.q, c.r)) || [];
    const w = kinds.length > 2 ? 21 : 27;
    kinds.forEach((key, i) => {
      const img = kit.loadAsset ? kit.loadAsset(`monsters/${key}`) : null;
      if (!img) return;
      const k = w / Math.max(img.width, img.height);
      const x = c.x + (i - (kinds.length - 1) / 2) * w;
      ctx.drawImage(img, x - (img.width * k) / 2, c.y + 3 - (img.height * k) / 2, img.width * k, img.height * k);
    });
  }
}

/**
 * Названия территорий карты района — на свободном месте: на клетке территории, где нет меток.
 * busy — занятые прямоугольники, дополняется.
 */
function drawTerritoryLabels(ctx, layout, kit, busy, offsets = [0, -0.55, 0.4]) {
  ctx.font = `bold 13px ${kit.font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const terr of layout.territories) {
    const w = ctx.measureText(terr.text).width + 6;
    const mx = terr.cells.reduce((sum, c) => sum + c.x, 0) / terr.cells.length;
    const my = terr.cells.reduce((sum, c) => sum + c.y, 0) / terr.cells.length;
    let best = null;
    for (const { c, y } of terr.cells.flatMap((cell) => offsets.map((k) => ({ c: cell, y: cell.y + k * layout.size })))) {
      const x = Math.min(Math.max(c.x, w / 2 + 18), layout.width - w / 2 - 18);
      const r = { x0: x - w / 2, y0: y - 8, x1: x + w / 2, y1: y + 8 };
      const cost = overlapArea(r, busy) * 10 + Math.hypot(c.x - mx, y - my);
      if (!best || cost < best.cost) best = { r, x, y, cost };
    }
    busy.push(best.r);
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(247, 239, 216, 0.9)';
    ctx.strokeText(terr.text, best.x, best.y);
    ctx.fillStyle = '#3d2b18';
    ctx.fillText(terr.text, best.x, best.y);
  }
}

/** Площадь, которую прямоугольник a делит с busy. */
function overlapArea(a, busy) {
  return busy.reduce((sum, b) => sum
    + Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)), 0);
}

// Страны (GDD §3.8.3, §15.5): заливка цветом страны, граница, название под её землями.
// Цвета — фиолетовые и синие: не похожи на землю (зелень, песок, поля, вода) и не красные (красное —
// рамка окрестности и метка «Вы здесь»), иначе страну на карте не видно.
const REALM_LOOK = Object.freeze({
  own: { fill: 0.42, border: 3.4 },
  other: { fill: 0.22, border: 2.2 },
  palette: ['#7b3fa8', '#3b4fb8', '#a01d9c', '#4a2c8f', '#1e5aa8', '#6a1b9a', '#8e24aa', '#283593']
});

/** Стабильный цвет страны по id правителя: одна и та же страна — всегда один цвет. */
function realmColor(rulerId) {
  const pal = REALM_LOOK.palette;
  const hexColor = pal[(Number(rulerId) * 5 + 3) % pal.length];
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hexColor.slice(i, i + 2), 16));
  const dark = `rgb(${Math.round(r * 0.7)}, ${Math.round(g * 0.7)}, ${Math.round(b * 0.7)})`;
  return { hex: hexColor, fill: (a) => `rgba(${r}, ${g}, ${b}, ${a})`, line: dark };
}

/** Подписи регионов и плашка стартовой зоны (на основе и ещё раз — поверх стран). */
function drawRegionLabels(ctx, layout, kit) {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `italic bold 22px ${kit.font}`;
  for (const l of layout.labels) {
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(247, 239, 216, 0.92)';
    ctx.strokeText(l.text, l.x, l.y);
    ctx.fillStyle = '#3d2b18';
    ctx.fillText(l.text, l.x, l.y);
  }
  if (layout.starter) drawStarterBadge(ctx, layout.starter, kit);
}

/**
 * Страны на карте биома. Страна — род-правитель (без господина) и все его вассалы; её земля —
 * клетки территорий, которыми владеет кто-то из них. Ничья земля и стартовая зона — не страна.
 * @param {object} layout buildBiomeLayout
 * @param {{ territories: {id, owner_house_id}[], houses: {id, liege_house_id, name, realm_name, first}[] }} own
 * @param {number|null} selfHouseId род игрока
 * @param {(house) => string} nameOf подпись страны по роду-правителю
 * @param {{q,r}|null} center клетка слайма: рядом с ней название страны уходит вниз, под метку
 * @returns {{ rulerId, name, own, color, cells: {q,r,x,y}[], edges, label: {x,y} }[]}
 */
/**
 * Правитель (род без господина) каждой территории с владельцем и правитель рода игрока. Страна — род-
 * правитель и все его вассалы (GDD §3.8.3). Нужна карте биома и карте окрестности (границы стран).
 * @returns {{ owner: Map<number, number|null>, selfRuler: number|null, byId: Map<number, object> }}
 */
function territoryRulers({ territories, houses }, selfHouseId) {
  const byId = new Map(houses.map((h) => [Number(h.id), h]));
  const rulerOf = (id) => {
    let h = byId.get(Number(id));
    const seen = new Set();
    while (h && h.liege_house_id && !seen.has(h.id) && byId.has(Number(h.liege_house_id))) {
      seen.add(h.id);
      h = byId.get(Number(h.liege_house_id));
    }
    return h ? Number(h.id) : null;
  };
  const owner = new Map(territories.map((t) => [Number(t.id), rulerOf(t.owner_house_id)]));
  return { owner, selfRuler: selfHouseId ? rulerOf(selfHouseId) : null, byId };
}

/**
 * Земли титулов рода (GDD §3.8.3, §15.5): район графства, регион герцогства. Титул — право на землю,
 * а не владение, поэтому cells помечены held (земля рода и его вассалов) — остальные ещё чужие.
 * Королевство — весь биом: без границы (edges пуст). Стартовая зона в титул не входит.
 * @param {{kind, unit_id, name}[]} titles
 * @returns {{ kind, name, held: number, total: number, cells: {q,r}[], free: {x,y}[], edges, label }[]}
 */
function buildTitleLands(layout, titles, own, selfHouseId) {
  const liege = new Map(own.houses.map((h) => [Number(h.id), h.liege_house_id ? Number(h.liege_house_id) : null]));
  const mine = (houseId) => {
    const seen = new Set();
    for (let id = Number(houseId); id && !seen.has(id); id = liege.get(id)) {
      if (id === Number(selfHouseId)) return true;
      seen.add(id);
    }
    return false;
  };
  const held = new Set(own.territories.filter((t) => mine(t.owner_house_id)).map((t) => Number(t.id)));
  const at = new Map(layout.cells.map((c) => [hex.key(c.q, c.r), c]));
  return titles.map(({ kind, unit_id: unitId, name }) => {
    const inside = (c) => Boolean(c) && !c.starter && c.territoryId != null
      && (kind === 'kingdom' || Number(kind === 'duchy' ? c.regionId : c.districtId) === Number(unitId));
    const cells = layout.cells.filter(inside);
    const territories = new Set(cells.map((c) => Number(c.territoryId)));
    const out = { kind, name, held: [...territories].filter((t) => held.has(t)).length, total: territories.size, cells: cells.map((c) => ({ q: c.q, r: c.r })), free: [], edges: [], label: null };
    if (kind === 'kingdom' || !cells.length) return out;
    out.free = cells.filter((c) => !held.has(Number(c.territoryId))).map((c) => ({ x: c.x, y: c.y }));
    for (const c of cells) {
      for (const dir of hex.DIRECTION_KEYS) {
        const n = hex.neighbor(c.q, c.r, dir);
        if (inside(at.get(hex.key(n.q, n.r)))) continue;
        const idx = { ne: [0, 1], e: [1, 2], se: [2, 3], sw: [3, 4], w: [4, 5], nw: [5, 0] }[dir];
        const a = vertexAt(c.x, c.y, layout.size, idx[0]);
        const b = vertexAt(c.x, c.y, layout.size, idx[1]);
        out.edges.push({ x1: a[0], y1: a[1], x2: b[0], y2: b[1] });
      }
    }
    // Подпись — на верхнем крае земель: в середине стоят название страны и метка слайма.
    const top = Math.min(...cells.map((c) => c.y));
    const row = cells.filter((c) => c.y < top + layout.size);
    out.label = { x: row.reduce((sum, c) => sum + c.x, 0) / row.length, y: Math.max(top - layout.size, layout.area ? 96 : 0) };
    return out;
  });
}

const TITLE_LOOK = Object.freeze({ line: '#b8860b', free: 'rgba(150, 100, 0, 0.6)', text: '#6b4a00' });

/** Земли титулов рода: штриховка ещё чужой земли и золотой пунктир границы (под метками). */
function drawTitleLands(ctx, layout, lands) {
  for (const land of lands || []) {
    // Ещё чужая земля — штриховкой: заливка терялась бы на жёлтых полях.
    ctx.strokeStyle = TITLE_LOOK.free;
    ctx.lineWidth = 1.3;
    const s = layout.size;
    for (const c of land.free) {
      ctx.save();
      hexPath(ctx, c.x, c.y, s + 0.5);
      ctx.clip();
      ctx.beginPath();
      // Линии x + y = k·шаг — общие для соседних клеток.
      const step = 7;
      for (let k = Math.ceil((c.x + c.y - 2 * s) / step) * step; k <= c.x + c.y + 2 * s; k += step) {
        ctx.moveTo(k - c.y + s, c.y - s);
        ctx.lineTo(k - c.y - s, c.y + s);
      }
      ctx.stroke();
      ctx.restore();
    }
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255, 250, 225, 0.95)';
    ctx.lineWidth = land.kind === 'duchy' ? 8 : 6.5;
    strokeEdges(ctx, land.edges);
    ctx.strokeStyle = TITLE_LOOK.line;
    ctx.lineWidth = land.kind === 'duchy' ? 4.5 : 3.2;
    ctx.setLineDash([9, 6]);
    strokeEdges(ctx, land.edges);
    ctx.setLineDash([]);
  }
}

function drawTitleLabels(ctx, layout, lands, kit) {
  ctx.font = `bold 15px ${kit.font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const land of lands || []) {
    if (!land.label) continue;
    const w = ctx.measureText(land.name).width + 18;
    const x = Math.min(Math.max(land.label.x, w / 2 + 20), layout.width - w / 2 - 20);
    ctx.fillStyle = 'rgba(255, 244, 205, 0.96)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x - w / 2, land.label.y - 12, w, 24, 7);
    else ctx.rect(x - w / 2, land.label.y - 12, w, 24);
    ctx.fill();
    ctx.strokeStyle = TITLE_LOOK.line;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.fillStyle = TITLE_LOOK.text;
    ctx.fillText(land.name, x, land.label.y + 1);
  }
}

// Чужие титулы — серебром и тоньше своих, без штриховки: она значит «ещё не твоё».
const OTHER_TITLE_LOOK = Object.freeze({ line: '#56616e', text: '#3b444e' });

/** Земли чужих титулов: серебряный пунктир границы (под своими — золотыми). */
function drawOtherTitles(ctx, layout, lands) {
  ctx.lineCap = 'round';
  for (const land of lands || []) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = land.kind === 'duchy' ? 6 : 4.8;
    strokeEdges(ctx, land.edges);
    ctx.strokeStyle = OTHER_TITLE_LOOK.line;
    ctx.lineWidth = land.kind === 'duchy' ? 3.4 : 2.3;
    ctx.setLineDash([5, 6]);
    strokeEdges(ctx, land.edges);
    ctx.setLineDash([]);
  }
}

/** Подписи чужих титулов: на верхнем крае земель, занято — ниже; нигде не влезла — только граница. */
function drawOtherTitleLabels(ctx, layout, lands, kit, busy) {
  ctx.font = `bold 13px ${kit.font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const land of lands || []) {
    if (!land.label) continue;
    const w = ctx.measureText(land.name).width + 14;
    const x = Math.min(Math.max(land.label.x, w / 2 + 20), layout.width - w / 2 - 20);
    const bottom = Math.max(...land.edges.map((e) => Math.max(e.y1, e.y2)));
    let r = null;
    for (let y = land.label.y; y <= bottom && !r; y += 12) {
      const at = { x0: x - w / 2, y0: y - 11, x1: x + w / 2, y1: y + 11 };
      if (!overlapArea(at, busy)) r = at;
    }
    if (!r) continue;
    busy.push(r);
    ctx.fillStyle = 'rgba(244, 246, 248, 0.95)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(r.x0, r.y0, w, 22, 6);
    else ctx.rect(r.x0, r.y0, w, 22);
    ctx.fill();
    ctx.strokeStyle = OTHER_TITLE_LOOK.line;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = OTHER_TITLE_LOOK.text;
    ctx.fillText(land.name, x, r.y0 + 12);
  }
}

function buildRealms(layout, own, selfHouseId, nameOf, center = null) {
  const { owner, selfRuler, byId } = territoryRulers(own, selfHouseId);
  const realms = new Map();
  const at = new Map();
  for (const c of layout.cells) {
    if (c.starter || c.territoryId == null) continue;
    const ruler = owner.get(Number(c.territoryId));
    if (ruler == null) continue;
    if (!realms.has(ruler)) {
      realms.set(ruler, {
        rulerId: ruler, name: nameOf(byId.get(ruler)), own: ruler === selfRuler, color: realmColor(ruler), cells: [], edges: []
      });
    }
    realms.get(ruler).cells.push(c);
    at.set(hex.key(c.q, c.r), ruler);
  }
  const s = layout.size;
  center = center ? cellPoint(layout, center.q, center.r) : null;
  for (const realm of realms.values()) {
    for (const c of realm.cells) {
      for (const dir of hex.DIRECTION_KEYS) {
        const n = hex.neighbor(c.q, c.r, dir);
        if (at.get(hex.key(n.q, n.r)) === realm.rulerId) continue;
        const idx = { ne: [0, 1], e: [1, 2], se: [2, 3], sw: [3, 4], w: [4, 5], nw: [5, 0] }[dir];
        const a = vertexAt(c.x, c.y, s, idx[0]);
        const b = vertexAt(c.x, c.y, s, idx[1]);
        realm.edges.push({ x1: a[0], y1: a[1], x2: b[0], y2: b[1] });
      }
    }
    const mx = realm.cells.reduce((sum, c) => sum + c.x, 0) / realm.cells.length;
    const my = realm.cells.reduce((sum, c) => sum + c.y, 0) / realm.cells.length;
    const best = realm.cells.reduce((b, c) => (Math.hypot(c.x - mx, c.y - my) < Math.hypot(b.x - mx, b.y - my) ? c : b));
    realm.label = { x: best.x, y: best.y };
    // Слайм рядом — название под нижним краем земель: над клеткой слайма метка «Вы здесь» и значки.
    if (center && Math.hypot(center.x - best.x, center.y - best.y) < s * 4) {
      const bottom = Math.max(...realm.cells.filter((c) => Math.abs(c.x - best.x) < s * 2.5).map((c) => c.y));
      realm.label.y = Math.max(bottom, center.y) + s + 16;
    }
    // Не на подписи региона — чуть ниже неё.
    for (const l of layout.labels || []) {
      if (Math.abs(l.x - realm.label.x) < 140 && Math.abs(l.y - realm.label.y) < 28) realm.label.y = l.y + 30;
    }
  }
  // Своя страна — последней: её граница поверх соседних.
  return [...realms.values()].sort((a, b) => (a.own - b.own) || (a.rulerId - b.rulerId));
}

/**
 * Место плашки w×h: первое из середины земель, под ними, над ними, где она не задевает busy
 * ([{x0, y0, x1, y1}]); нигде — наименьшее перекрытие. Занятое место добавляется в busy.
 */
function placePlate(layout, realm, w, h, busy) {
  const ys = realm.cells.map((c) => c.y);
  const gap = layout.size + h / 2 + 4;
  const { y } = realm.label;
  const x = Math.min(Math.max(realm.label.x, w / 2 + 20), layout.width - w / 2 - 20);
  const top = Math.min(...ys) - gap;
  const bottom = Math.max(...ys) + gap;
  const rect = (py) => ({ x0: x - w / 2, y0: py - h / 2, x1: x + w / 2, y1: py + h / 2 });
  let best = null;
  for (const py of [y, bottom, top, bottom + h + 4, top - h - 4]) {
    if (py < h || py > layout.height - h) continue;
    const cost = overlapArea(rect(py), busy);
    if (!best || cost < best.cost) best = { y: py, cost };
    if (!cost) break;
  }
  const py = best ? best.y : Math.min(Math.max(y, h), layout.height - h);
  busy.push(rect(py));
  return { x, y: py };
}

/** Страны поверх основы карты: заливка, граница, название на плашке цвета страны. */
/** underLabels — что нарисовать между границами стран и подписями (земли титулов). */
function drawRealms(ctx, layout, realms, kit, busy = [], underLabels = null) {
  if (!realms || !realms.length) {
    if (underLabels) { underLabels(); drawRegionLabels(ctx, layout, kit); }
    return;
  }
  const { font } = kit;
  const s = layout.size;
  for (const realm of realms) {
    const look = realm.own ? REALM_LOOK.own : REALM_LOOK.other;
    ctx.fillStyle = realm.color.fill(look.fill);
    for (const c of realm.cells) {
      hexPath(ctx, c.x, c.y, s + 0.5);
      ctx.fill();
    }
  }
  ctx.lineCap = 'round';
  for (const realm of realms) {
    const look = realm.own ? REALM_LOOK.own : REALM_LOOK.other;
    ctx.strokeStyle = 'rgba(255, 250, 235, 0.85)';
    ctx.lineWidth = look.border + 3;
    strokeEdges(ctx, realm.edges);
    ctx.strokeStyle = realm.color.line;
    ctx.globalAlpha = realm.own ? 1 : 0.75;
    ctx.lineWidth = look.border;
    strokeEdges(ctx, realm.edges);
    ctx.globalAlpha = 1;
  }
  if (underLabels) underLabels();
  // Подписи регионов и стартовая зона — поверх заливки стран, названия стран — поверх всего.
  drawRegionLabels(ctx, layout, kit);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const taken = busy;
  // Своя страна выбирает место первой.
  for (const realm of [...realms].reverse()) {
    ctx.font = `bold ${realm.own ? 19 : 16}px ${font}`;
    const w = ctx.measureText(realm.name).width + 22;
    const h = realm.own ? 30 : 26;
    const { x, y } = placePlate(layout, realm, w, h, taken);
    ctx.globalAlpha = realm.own ? 1 : 0.85;
    ctx.fillStyle = 'rgba(250, 244, 226, 0.95)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x - w / 2, y - h / 2, w, h, 8);
    else ctx.rect(x - w / 2, y - h / 2, w, h);
    ctx.fill();
    ctx.strokeStyle = realm.color.line;
    ctx.lineWidth = realm.own ? 2.5 : 1.6;
    ctx.stroke();
    ctx.fillStyle = realm.color.line;
    ctx.fillText(realm.name, x, y + 1);
    ctx.globalAlpha = 1;
  }
}

/** Оставшиеся клетки пути «Идти к…» (activity.path со следующего шага); не идёт — []. */
function remainingRoute(activity) {
  if (activity?.type !== 'move' || !Array.isArray(activity.path)) return [];
  return activity.path.slice(activity.step || 0).map((c) => ({ q: c.q, r: c.r }));
}

/** Дело шага АФК для значка на карте: { type, asset, ...параметры }; null — не рисуем (идти, поесть). */
function afkAct(step) {
  if (step.type === 'gather') return step.resource ? { type: 'gather', resource: step.resource, asset: `resources/${step.resource}` } : null;
  if (step.type === 'craft') {
    const skill = RECIPES[step.recipe]?.skill;
    return { type: 'craft', recipe: step.recipe, asset: AFK_ROUTE.craft[skill] || 'buildings/_site' };
  }
  const asset = AFK_ROUTE.acts[step.type];
  return asset ? { type: step.type, asset } : null;
}

/**
 * Маршрут сценария АФК для карты биома: точки (клетки целей «Идти») и дела у каждой.
 * Сценарий в АФК идёт по кругу: с повтором — сразу, без повтора — его снова выбирают на следующей
 * мысли (GDD §3.5). Поэтому маршрут — замкнутый, а дела до первого «Идти» делаются там, где
 * закончился прошлый проход (последняя точка). Без «Идти» — одна точка, origin (дела на месте).
 * Соседние точки на одной клетке сливаются. targets — как в afkService.resolveGoTargets («сценарий:номер шага» → {q, r}).
 * @returns {{ stops: {q, r, acts}[], loop: boolean }}
 */
function afkRoute(scenario, targets, origin) {
  const add = (stop, act) => {
    if (act && !stop.acts.some((a) => a.asset === act.asset)) stop.acts.push(act);
  };
  const start = { q: origin.q, r: origin.r, acts: [] };
  const stops = [];
  let cur = start;
  (scenario.steps || []).forEach((step, i) => {
    if (step.type === 'go') {
      const t = targets[`${scenario.id}:${i}`];
      if (!t) return;
      const last = stops[stops.length - 1];
      if (last && last.q === t.q && last.r === t.r) { cur = last; return; }
      cur = { q: t.q, r: t.r, acts: [] };
      stops.push(cur);
      return;
    }
    add(cur, afkAct(step));
  });
  if (!stops.length) return { stops: [start], loop: false };
  // По кругу: дела до первого «Идти» — там, где закончился прошлый проход (последняя точка).
  const last = stops[stops.length - 1];
  for (const a of start.acts) add(last, a);
  if (stops.length > 1 && stops[0].q === last.q && stops[0].r === last.r) {
    for (const a of stops.pop().acts) add(stops[0], a);
  }
  return { stops, loop: stops.length > 1 };
}

/** Точка клетки на карте биома; null — клетки нет. */
function cellPoint(layout, q, r) {
  const t = layout.cells.find((c) => c.q === q && c.r === r);
  return t ? { x: t.x, y: t.y } : null;
}

// ── Рендер ──────────────────────────────────────────────────────────────────

function hexPath(ctx, x, y, s) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const [px, py] = vertexAt(x, y, s, i);
    if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
  }
  ctx.closePath();
}

function strokeEdges(ctx, edges) {
  ctx.beginPath();
  for (const e of edges) {
    ctx.moveTo(e.x1, e.y1);
    ctx.lineTo(e.x2, e.y2);
  }
  ctx.stroke();
}

/** Смешать цвет #rrggbb с бумагой: карта — не фото, цвета приглушённые. */
function muted(hexColor, paper, k) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const a = p(hexColor);
  const b = p(paper);
  return `rgb(${a.map((v, i) => Math.round(v * (1 - k) + b[i] * k)).join(', ')})`;
}

/** Щит (рисунок кодом: эмодзи canvas не рисует). */
function shield(ctx, x, y, r) {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x + r * 0.55, y - r * 0.72, x + r * 0.85, y - r * 0.78);
  ctx.quadraticCurveTo(x + r * 0.9, y + r * 0.25, x, y + r);
  ctx.quadraticCurveTo(x - r * 0.9, y + r * 0.25, x - r * 0.85, y - r * 0.78);
  ctx.quadraticCurveTo(x - r * 0.55, y - r * 0.72, x, y - r);
  ctx.closePath();
  ctx.fillStyle = '#2f8f5b';
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x - r * 0.35, y - r * 0.02);
  ctx.lineTo(x - r * 0.05, y + r * 0.3);
  ctx.lineTo(x + r * 0.4, y - r * 0.3);
  ctx.stroke();
}

/** Плашка стартовой зоны: щит и «Стартовая зона — безопасно». */
function drawStarterBadge(ctx, st, kit) {
  const { font, INK } = kit;
  ctx.save();
  ctx.font = `bold 16px ${font}`;
  const text = st.text || '';
  const tw = text ? ctx.measureText(text).width : 0;
  const r = 11;
  const w = tw + (text ? 2 * r + 26 : 2 * r + 10);
  const h = 30;
  const x0 = st.x - w / 2;
  ctx.shadowColor = 'rgba(30, 20, 10, 0.35)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = 'rgba(247, 244, 225, 0.97)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x0, st.y - h / 2, w, h, h / 2);
  else ctx.rect(x0, st.y - h / 2, w, h);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = '#2f8f5b';
  ctx.lineWidth = 2;
  ctx.stroke();
  shield(ctx, x0 + 8 + r, st.y, r);
  if (text) {
    ctx.fillStyle = '#1f5e3b';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x0 + 2 * r + 16, st.y + 1);
  }
  ctx.restore();
  void INK;
}

/** Плашка с названием вверху листа. */
function drawTitlePlate(ctx, layout, { font, INK }) {
  const W = layout.width;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (layout.title) {
    ctx.font = `bold 30px ${font}`;
    const w = ctx.measureText(layout.title).width + 70;
    const y = BIOME_MAP.titleH / 2 + 4;
    ctx.fillStyle = 'rgba(247, 239, 216, 0.96)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(W / 2 - w / 2, y - 26, w, 52, 12);
    else ctx.rect(W / 2 - w / 2, y - 26, w, 52);
    ctx.fill();
    ctx.strokeStyle = `rgba(${INK}, 0.85)`;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#3d2b18';
    ctx.fillText(layout.title, W / 2, y + 1);
  }
}

/** Основа: бумага, клетки, значки гор и рощ, границы, названия регионов, плашка, рамка. */
function drawBase(layout, kit) {
  const { canvasLib, font, seededRandom, PARCHMENT, INK, TERRAIN_COLORS } = kit;
  const { width: W, height: H, size: s } = layout;
  const cv = canvasLib.createCanvas(W, H);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = PARCHMENT;
  ctx.fillRect(0, 0, W, H);
  const rand = seededRandom(0xB10E);
  for (let i = 0; i < 1400; i++) {
    ctx.fillStyle = `rgba(110, 78, 42, ${0.03 + rand() * 0.07})`;
    ctx.fillRect(rand() * W, rand() * H, 1 + rand() * 1.4, 1 + rand() * 1.4);
  }

  for (const t of layout.cells) {
    hexPath(ctx, t.x, t.y, s + 0.5);
    ctx.fillStyle = muted(TERRAIN_COLORS[t.terrain] || '#999999', PARCHMENT, layout.area ? 0.3 : 0.5);
    ctx.fill();
  }
  // Стартовая зона — мягкая зелёная заливка поверх её клеток.
  for (const t of layout.cells) {
    if (!t.starter) continue;
    hexPath(ctx, t.x, t.y, s + 0.5);
    ctx.fillStyle = 'rgba(90, 190, 120, 0.22)';
    ctx.fill();
  }
  // Значки рельефа: горы — пики, роща — кроны, холмы — дуги.
  for (const t of layout.cells) {
    if (t.terrain === 'mountain') {
      ctx.fillStyle = 'rgba(90, 80, 70, 0.4)';
      ctx.beginPath();
      ctx.moveTo(t.x - s * 0.55, t.y + s * 0.35);
      ctx.lineTo(t.x, t.y - s * 0.55);
      ctx.lineTo(t.x + s * 0.55, t.y + s * 0.35);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.beginPath();
      ctx.moveTo(t.x - s * 0.18, t.y - s * 0.24);
      ctx.lineTo(t.x, t.y - s * 0.55);
      ctx.lineTo(t.x + s * 0.18, t.y - s * 0.24);
      ctx.closePath();
      ctx.fill();
    } else if (t.terrain === 'grove') {
      ctx.fillStyle = 'rgba(40, 95, 50, 0.3)';
      for (const [dx, dy] of [[-0.3, 0.1], [0.25, -0.15], [0.15, 0.3]]) {
        ctx.beginPath();
        ctx.arc(t.x + dx * s, t.y + dy * s, s * 0.22, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (t.terrain === 'hill' || t.terrain === 'foothill') {
      ctx.strokeStyle = 'rgba(110, 85, 55, 0.3)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(t.x, t.y + s * 0.25, s * 0.4, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
    }
  }

  if (layout.area) {
    // Координаты — у нижнего края клетки, границы территорий — тонкой сплошной.
    ctx.font = `11px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = `rgba(${INK}, 0.55)`;
    for (const t of layout.cells) ctx.fillText(coords.text(t), t.x, t.y + s * 0.68);
    ctx.strokeStyle = `rgba(${INK}, 0.4)`;
    ctx.lineWidth = 1.3;
    strokeEdges(ctx, layout.territoryEdges);
  }
  ctx.lineCap = 'round';
  ctx.strokeStyle = `rgba(${INK}, 0.35)`;
  ctx.lineWidth = layout.area ? 2.4 : 1;
  ctx.setLineDash([3, 3]);
  strokeEdges(ctx, layout.districtEdges);
  ctx.setLineDash([]);
  ctx.strokeStyle = `rgba(${INK}, 0.85)`;
  ctx.lineWidth = 2.4;
  strokeEdges(ctx, layout.regionEdges);
  ctx.strokeStyle = `rgba(${INK}, 0.6)`;
  ctx.lineWidth = 1.6;
  strokeEdges(ctx, layout.coastEdges);
  // Граница стартовой зоны: светлая подложка и зелёный пунктир поверх.
  ctx.strokeStyle = 'rgba(255, 250, 235, 0.9)';
  ctx.lineWidth = 6;
  strokeEdges(ctx, layout.starterEdges || []);
  ctx.strokeStyle = '#2f8f5b';
  ctx.lineWidth = 3;
  ctx.setLineDash([8, 5]);
  strokeEdges(ctx, layout.starterEdges || []);
  ctx.setLineDash([]);

  drawRegionLabels(ctx, layout, kit);

  drawTitlePlate(ctx, layout, kit);

  const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
  v.addColorStop(0, 'rgba(90, 60, 30, 0)');
  v.addColorStop(1, 'rgba(90, 60, 30, 0.35)');
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = `rgba(${INK}, 0.85)`;
  ctx.lineWidth = 3;
  ctx.strokeRect(8, 8, W - 16, H - 16);
  ctx.lineWidth = 1;
  ctx.strokeRect(14, 14, W - 28, H - 28);
  return cv;
}

/**
 * Маршрут «Идти к…»: пунктир от слайма по оставшимся клеткам пути, стрелки по ходу и флажок цели.
 * route — оставшиеся клетки (activity.path.slice(activity.step)); пусто — ничего не рисуется.
 */
function drawRoute(ctx, layout, center, route) {
  if (!route || !route.length) return;
  const at = new Map(layout.cells.map((c) => [hex.key(c.q, c.r), c]));
  const pts = [center, ...route].map((c) => at.get(hex.key(c.q, c.r))).filter(Boolean);
  if (pts.length < 2) return;
  const s = layout.mark || layout.size;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const line = () => {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
  };
  ctx.strokeStyle = 'rgba(255, 250, 235, 0.9)';
  ctx.lineWidth = 8;
  line();
  ctx.strokeStyle = '#c0392b';
  ctx.lineWidth = 3.5;
  ctx.setLineDash([9, 6]);
  line();
  ctx.setLineDash([]);
  // Стрелки по ходу — на каждом третьем отрезке.
  ctx.fillStyle = '#c0392b';
  for (let i = 1; i < pts.length; i += 3) {
    const a = pts[i - 1];
    const b = pts[i];
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const k = Math.max(6, s * 0.6);
    ctx.beginPath();
    ctx.moveTo(mx + Math.cos(ang) * k, my + Math.sin(ang) * k);
    ctx.lineTo(mx + Math.cos(ang + 2.5) * k, my + Math.sin(ang + 2.5) * k);
    ctx.lineTo(mx + Math.cos(ang - 2.5) * k, my + Math.sin(ang - 2.5) * k);
    ctx.closePath();
    ctx.fill();
  }
  // Флажок цели.
  const g = pts[pts.length - 1];
  const pole = Math.max(22, s * 2.2);
  ctx.beginPath();
  ctx.arc(g.x, g.y, Math.max(5, s * 0.5), 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(192, 57, 43, 0.35)';
  ctx.fill();
  ctx.strokeStyle = '#3d2b18';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(g.x, g.y);
  ctx.lineTo(g.x, g.y - pole);
  ctx.stroke();
  ctx.fillStyle = '#2e7dd1';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(g.x, g.y - pole);
  ctx.lineTo(g.x + pole * 0.65, g.y - pole * 0.8);
  ctx.lineTo(g.x, g.y - pole * 0.6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/** Радиус кружка с числом слаймов. */
const groupR = (layout) => Math.max(11, (layout.mark || layout.size) * 1.05);

/** Слаймы рода по клеткам (карта района): кружок — в правом верхнем углу клетки. */
function cellGroups(layout, slimes) {
  const at = new Map(layout.cells.map((c) => [hex.key(c.q, c.r), c]));
  const groups = new Map();
  for (const m of slimes || []) {
    const c = at.get(hex.key(m.q, m.r));
    if (!c) continue;
    const k = hex.key(c.q, c.r);
    if (!groups.has(k)) groups.set(k, { x: c.x + layout.size * 0.42, y: c.y - layout.size * 0.42, n: 0 });
    groups.get(k).n += 1;
  }
  return [...groups.values()];
}

/** Картинка постройки на клетке карты района; false — PNG нет, рисуется ромб. */
function drawBuildingIcon(ctx, layout, b, c, kit) {
  const img = kit.loadAsset ? (kit.loadAsset(b.asset) || (b.fallback && kit.loadAsset(b.fallback))) : null;
  if (!img) return false;
  const h = Math.min(layout.size * 1.25, (img.height / img.width) * layout.size * 1.35);
  const w = (img.width / img.height) * h;
  if (b.site) {
    ctx.strokeStyle = '#e67e22';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 4]);
    hexPath(ctx, c.x, c.y, layout.size * 0.9);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.drawImage(img, c.x - w / 2, c.y + layout.size * 0.42 - h, w, h);
  return true;
}

/** Радиус кружка босса на карте района. */
const bossR = (layout) => Math.max(13, layout.size * 0.45);

/** Точка кружка босса: левый верхний угол клетки (правый верхний — слаймы рода, середина — постройка). */
function bossPoint(layout, b) {
  const c = cellPoint(layout, b.q, b.r);
  return c ? { x: c.x - layout.size * 0.42, y: c.y - layout.size * 0.42 } : null;
}

/**
 * Рейд-боссы и стражи руин на карте района (GDD §15.5) — схематично: фиолетовый кружок с белой
 * обводкой и картинкой босса (молодой — картинкой взрослого, нет картинки — «!»).
 * bosses — [{ key, q, r }].
 */
function drawBosses(ctx, layout, bosses, kit) {
  if (!bosses || !bosses.length) return;
  const r = bossR(layout);
  ctx.save();
  for (const b of bosses) {
    const p = bossPoint(layout, b);
    if (!p) continue;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = BOSS_LOOK.fill;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
    const img = kit.loadAsset ? (kit.loadAsset(`monsters/${b.key}`) || (b.key.endsWith('_young') && kit.loadAsset(`monsters/${b.key.replace(/_young$/, '')}`))) : null;
    if (img) {
      const k = (r * 1.6) / Math.max(img.width, img.height);
      ctx.drawImage(img, p.x - (img.width * k) / 2, p.y - (img.height * k) / 2, img.width * k, img.height * k);
    } else {
      ctx.font = `bold ${Math.round(r * 1.3)}px ${kit.font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      ctx.fillText('!', p.x, p.y + 1);
    }
  }
  ctx.restore();
}

const BOSS_LOOK = Object.freeze({ fill: '#7b3fa0' });

/**
 * Слаймы рода числом на территории (GDD §15.5): [{ x, y, n }]. Кружок — на клетке территории,
 * ближайшей к её середине; клетки без территории — сами по себе. avoid — точка метки «Вы здесь»:
 * кружок рядом с ней уходит влево под клетку. busyCells — занятые клетки (точки маршрута, постройки).
 */
function slimeGroups(layout, slimes, avoid = null, busyCells = new Set()) {
  const at = new Map(layout.cells.map((c) => [hex.key(c.q, c.r), c]));
  const groups = new Map();
  for (const m of slimes || []) {
    const c = at.get(hex.key(m.q, m.r));
    if (!c) continue;
    const k = c.territoryId != null ? `t${c.territoryId}` : hex.key(c.q, c.r);
    if (!groups.has(k)) groups.set(k, { cell: c, n: 0 });
    groups.get(k).n += 1;
  }
  return [...groups.values()].map(({ cell, n }) => {
    const list = cell.territoryId != null ? layout.cells.filter((c) => c.territoryId === cell.territoryId) : [cell];
    const mx = list.reduce((sum, c) => sum + c.x, 0) / list.length;
    const my = list.reduce((sum, c) => sum + c.y, 0) / list.length;
    const spare = list.filter((c) => !busyCells.has(hex.key(c.q, c.r)));
    const p = (spare.length ? spare : list).reduce((b, c) => (Math.hypot(c.x - mx, c.y - my) < Math.hypot(b.x - mx, b.y - my) ? c : b));
    const near = avoid && Math.abs(p.x - avoid.x) < layout.size * 2 && p.y - avoid.y < layout.size && avoid.y - p.y < layout.size * 4;
    return near ? { x: avoid.x - groupR(layout) - layout.size, y: avoid.y + groupR(layout) + layout.size, n } : { x: p.x, y: p.y, n };
  });
}

/**
 * Род на карте-схеме: постройки — маленький ромб на клетке (стройки — оранжевый, пустой), другие
 * слаймы рода — синий кружок с числом на территории.
 * marks — { buildings: [{q, r, site}], slimes: [{q, r}] }.
 */
function drawHouseMarks(ctx, layout, marks, kit, groups = slimeGroups(layout, marks?.slimes)) {
  if (!marks) return;
  const at = new Map(layout.cells.map((c) => [hex.key(c.q, c.r), c]));
  const d = Math.max(5, (layout.mark || layout.size) * 0.55);
  ctx.save();
  for (const b of marks.buildings || []) {
    const c = at.get(hex.key(b.q, b.r));
    if (!c) continue;
    if (layout.area && drawBuildingIcon(ctx, layout, b, c, kit)) continue;
    ctx.beginPath();
    ctx.moveTo(c.x, c.y - d);
    ctx.lineTo(c.x + d, c.y);
    ctx.lineTo(c.x, c.y + d);
    ctx.lineTo(c.x - d, c.y);
    ctx.closePath();
    ctx.fillStyle = b.site ? '#fff7e6' : '#8e5b34';
    ctx.fill();
    ctx.strokeStyle = b.site ? '#e67e22' : '#ffffff';
    ctx.lineWidth = b.site ? 2.4 : 1.4;
    ctx.stroke();
  }
  const r = groupR(layout);
  ctx.font = `bold ${Math.round(r * 1.25)}px ${kit.font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const g of groups) {
    ctx.beginPath();
    ctx.arc(g.x, g.y, r, 0, Math.PI * 2);
    ctx.fillStyle = '#3f7fd6';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(String(g.n), g.x, g.y + 1);
  }
  ctx.restore();
}

/**
 * Маршруты АФК рода (GDD §15.5): цветной пунктир по клеткам пути от точки к точке (по кругу, если
 * сценарий повторяется), стрелки по ходу, у точек — ряд кружков с картинкой дела под клеткой.
 * routes — [{ color, cells: {q,r}[] (весь путь), loop, stops: [{q, r, acts: [{asset}]}] }].
 */
function drawAfkRoutes(ctx, layout, routes, kit) {
  if (!routes || !routes.length) return;
  const at = new Map(layout.cells.map((c) => [hex.key(c.q, c.r), c]));
  const s = layout.mark || layout.size;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const route of routes) {
    const pts = route.cells.map((c) => at.get(hex.key(c.q, c.r))).filter(Boolean);
    if (pts.length < 2) continue;
    const line = () => {
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.stroke();
    };
    ctx.strokeStyle = 'rgba(255, 250, 235, 0.85)';
    ctx.lineWidth = 6.5;
    line();
    ctx.strokeStyle = route.color;
    ctx.lineWidth = 3;
    ctx.setLineDash([2, 6]);
    line();
    ctx.setLineDash([]);
    ctx.fillStyle = route.color;
    for (let i = 2; i < pts.length; i += 4) {
      const a = pts[i - 1];
      const b = pts[i];
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const k = Math.max(5, s * 0.5);
      ctx.beginPath();
      ctx.moveTo(mx + Math.cos(ang) * k, my + Math.sin(ang) * k);
      ctx.lineTo(mx + Math.cos(ang + 2.5) * k, my + Math.sin(ang + 2.5) * k);
      ctx.lineTo(mx + Math.cos(ang - 2.5) * k, my + Math.sin(ang - 2.5) * k);
      ctx.closePath();
      ctx.fill();
    }
  }
  // Точки и значки дел — поверх всех линий. Дела всех маршрутов на одной клетке — одним рядом
  // (два слайма строят одну стройку — два значка их цветов рядом, а не друг на друге).
  const r = Math.max(11, s * 1.2);
  const byCell = new Map();
  for (const route of routes) {
    for (const stop of route.stops) {
      const c = at.get(hex.key(stop.q, stop.r));
      if (!c) continue;
      ctx.beginPath();
      ctx.arc(c.x, c.y, Math.max(3.5, s * 0.35), 0, Math.PI * 2);
      ctx.fillStyle = route.color;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      const k = hex.key(stop.q, stop.r);
      if (!byCell.has(k)) byCell.set(k, { c, items: [] });
      for (const act of stop.acts.slice(0, AFK_ROUTE.maxActsPerStop)) byCell.get(k).items.push({ act, color: route.color });
    }
  }
  for (const { c, items } of byCell.values()) {
    items.forEach(({ act, color }, i) => {
      const cx = c.x + (i - (items.length - 1) / 2) * (r * 2 + 3);
      const cy = c.y + r + Math.max(4, s * 0.45);
      ctx.save();
      ctx.shadowColor = 'rgba(40, 25, 10, 0.35)';
      ctx.shadowBlur = 4;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(250, 244, 226, 0.97)';
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      const img = kit.loadAsset ? kit.loadAsset(act.asset) : null;
      if (img) {
        const h = r * 1.7;
        const w = Math.min(r * 1.7, (img.width / img.height) * h);
        ctx.beginPath();
        ctx.arc(cx, cy, r - 1.2, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(img, cx - w / 2, cy - h / 2, w, h);
      } else {
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      }
      ctx.restore();
    });
  }
  ctx.restore();
}

/**
 * Метка слайма: рамка окрестности (что видно на экране «Карта»), маршрут «Идти к…», булавка и
 * подпись. route — оставшиеся клетки пути (необязательно).
 */
function drawMarker(ctx, layout, center, text, kit, route = null, marks = null, realms = null, afkRoutes = null, titles = null, habitat = null, otherTitles = null, bosses = null) {
  const { font, INK } = kit;
  const cellSize = layout.size;
  const s = layout.mark || layout.size;
  const p = cellPoint(layout, center.q, center.r);
  if (!p) return;
  // Окрестность радиуса экрана «Карта» — светлая подсветка с обводкой.
  ctx.save();
  ctx.fillStyle = 'rgba(255, 252, 235, 0.45)';
  const near = layout.cells.filter((c) => hex.distance(center, c) <= MAP_RENDER.radius);
  if (layout.area) ctx.fillStyle = 'rgba(255, 252, 235, 0.18)';
  for (const c of near) {
    hexPath(ctx, c.x, c.y, cellSize);
    ctx.fill();
  }
  // Красная рамка по внешнему краю окрестности.
  const IDX = { ne: [0, 1], e: [1, 2], se: [2, 3], sw: [3, 4], w: [4, 5], nw: [5, 0] };
  ctx.strokeStyle = 'rgba(200, 45, 35, 0.95)';
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const c of near) {
    for (const dir of hex.DIRECTION_KEYS) {
      const n = hex.neighbor(c.q, c.r, dir);
      if (hex.distance(center, n) <= MAP_RENDER.radius) continue;
      const a = vertexAt(c.x, c.y, cellSize, IDX[dir][0]);
      const b = vertexAt(c.x, c.y, cellSize, IDX[dir][1]);
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
    }
  }
  ctx.stroke();
  ctx.restore();
  // Страны — поверх подсветки окрестности (иначе своя страна вокруг слайма выцветает), под метками.
  const stops = (afkRoutes || []).flatMap((a) => a.stops);
  const groups = layout.area ? cellGroups(layout, marks?.slimes) : slimeGroups(layout, marks?.slimes, p, new Set([...stops, ...(marks?.buildings || [])].map((m) => hex.key(m.q, m.r))));
  const gr = groupR(layout);
  const busy = groups.map((g) => ({ x0: g.x - gr, y0: g.y - gr, x1: g.x + gr, y1: g.y + gr }));
  busy.push({ x0: p.x - 130, y0: p.y - 42, x1: p.x + 130, y1: p.y + 6 }); // булавка и «Вы здесь»
  for (const st of stops) {
    const c = cellPoint(layout, st.q, st.r);
    const half = Math.max(1, st.acts.length) * (s * 1.2 + 2);
    if (c) busy.push({ x0: c.x - half, y0: c.y - 6, x1: c.x + half, y1: c.y + s * 3 });
  }
  for (const x of titles || []) if (x.label) busy.push({ x0: x.label.x - 110, y0: x.label.y - 12, x1: x.label.x + 110, y1: x.label.y + 12 });
  for (const l of layout.labels) busy.push({ x0: l.x - 90, y0: l.y - 13, x1: l.x + 90, y1: l.y + 13 });
  if (layout.area) {
    for (const b of marks?.buildings || []) {
      const c = cellPoint(layout, b.q, b.r);
      if (c) busy.push({ x0: c.x - 24, y0: c.y - 30, x1: c.x + 24, y1: c.y + 16 });
    }
    const br = bossR(layout);
    for (const b of bosses || []) {
      const c = bossPoint(layout, b);
      if (c) busy.push({ x0: c.x - br, y0: c.y - br, x1: c.x + br, y1: c.y + br });
    }
    busy.push({ x0: layout.width / 2 - 170, y0: 0, x1: layout.width / 2 + 170, y1: 78 }); // плашка района
    if (layout.starter) busy.push({ x0: layout.starter.x - 145, y0: layout.starter.y - 16, x1: layout.starter.x + 145, y1: layout.starter.y + 16 });
  }
  const titled = Boolean(titles?.length || otherTitles?.length);
  drawRealms(ctx, layout, realms, kit, busy, titled ? () => {
    drawOtherTitles(ctx, layout, otherTitles);
    drawTitleLands(ctx, layout, titles);
  } : null);
  drawTitleLabels(ctx, layout, titles, kit);
  drawOtherTitleLabels(ctx, layout, otherTitles, kit, busy);
  if (habitat) drawHabitat(ctx, layout, habitat, kit);
  drawHouseMarks(ctx, layout, marks, kit, groups);
  if (layout.area) drawBosses(ctx, layout, bosses, kit);
  if (layout.area) {
    drawTerritoryLabels(ctx, layout, kit, busy, habitat ? [-0.55] : undefined);
    drawTitlePlate(ctx, layout, kit); // ещё раз — поверх заливки стран
  }
  // Маршрут АФК — поверх значков рода и подписей стран.
  drawAfkRoutes(ctx, layout, afkRoutes, kit);
  drawRoute(ctx, layout, center, route);
  // Пульс и булавка.
  for (const [r, a] of [[s * 3.2, 0.25], [s * 2.2, 0.45]]) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(214, 48, 36, ${a})`;
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  const h = Math.max(26, s * 2.4);
  ctx.save();
  ctx.shadowColor = 'rgba(40, 20, 10, 0.45)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = '#d6302a';
  ctx.beginPath();
  ctx.moveTo(p.x, p.y);
  ctx.bezierCurveTo(p.x - h * 0.15, p.y - h * 0.35, p.x - h * 0.42, p.y - h * 0.55, p.x - h * 0.42, p.y - h * 0.78);
  ctx.arc(p.x, p.y - h * 0.78, h * 0.42, Math.PI, 0);
  ctx.bezierCurveTo(p.x + h * 0.42, p.y - h * 0.55, p.x + h * 0.15, p.y - h * 0.35, p.x, p.y);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(p.x, p.y - h * 0.78, h * 0.16, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  // Подпись «Вы здесь» — справа от булавки, у правого края — слева.
  if (!text) return;
  ctx.font = `bold 18px ${font}`;
  const w = ctx.measureText(text).width + 20;
  // Справа от булавки, если влезает и не закрывает число слаймов рода — иначе слева.
  const badgeR = groupR(layout);
  const badges = groups;
  const ly0 = p.y - h * 0.78 - 14;
  const covers = (lx) => badges.some((b) => b.x + badgeR > lx && b.x - badgeR < lx + w && b.y + badgeR > ly0 && b.y - badgeR < ly0 + 28);
  const rightX = p.x + h * 0.55;
  const leftX = p.x - h * 0.55 - w;
  const fitsRight = p.x + h * 0.6 + w < layout.width - 20;
  const right = fitsRight && (!covers(rightX) || covers(leftX) || leftX < 20);
  const lx = right ? rightX : leftX;
  const ly = ly0;
  ctx.fillStyle = 'rgba(247, 239, 216, 0.96)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(lx, ly, w, 28, 8);
  else ctx.rect(lx, ly, w, 28);
  ctx.fill();
  ctx.strokeStyle = `rgba(${INK}, 0.85)`;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = '#b3261e';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, lx + 10, ly + 15);
}

module.exports = { AREA_MAP, buildAreaLayout, buildTitleLands, drawTitleLands, slimeGroups, BIOME_MAP, REALM_LOOK, realmColor, buildRealms, drawRealms, drawStarterBadge, buildBiomeLayout, cellPoint, drawBase, drawMarker, drawRoute, drawHouseMarks, remainingRoute,
  drawBosses, bossPoint, BOSS_LOOK, afkAct, afkRoute, drawAfkRoutes, territoryRulers
};
