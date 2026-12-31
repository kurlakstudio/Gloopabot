'use strict';

// Рендер картинки окрестности слайма (изометрия, docs/art/map-assets.md) из сцены mapScene.
// Рисует синхронно в главном потоке: 19 гексов — десятки миллисекунд. PNG-ассеты необязательны:
// нет файла — цветная заливка или простая фигура. Эмодзи на canvas не рисуются (правило Farm-tg).

const fs = require('fs');
const path = require('path');
const {
  MAP_RENDER, TERRAIN_COLORS, SIDE_COLORS, SEASON_LOOK, SHADOW, MONSTER_LOOK, COORDS, REALM_BORDER, ROAD
} = require('../constants/map-render');
const coords = require('../sim/coords');
const atmosphere = require('./mapAtmosphere');
const { projectShadow } = require('./shadowProjection');

let canvasLib = null;
if (process.env.DISABLE_CANVAS !== 'true') {
  try {
    canvasLib = require('canvas');
  } catch (err) {
    console.warn('[MAP-RENDER] canvas недоступен — карта показывается текстом:', err.message);
  }
}

// Шрифт с кириллицей, если положен в репозиторий (src/fonts/*.ttf); иначе — системный.
const FONT_DIR = path.join(__dirname, '..', 'fonts');
let FONT_FAMILY = '"DejaVu Sans", "Helvetica Neue", Arial, sans-serif';
if (canvasLib && fs.existsSync(FONT_DIR)) {
  for (const file of fs.readdirSync(FONT_DIR).filter((f) => f.toLowerCase().endsWith('.ttf'))) {
    try {
      canvasLib.registerFont(path.join(FONT_DIR, file), { family: 'MapFont', weight: /bold/i.test(file) ? 'bold' : 'normal' });
      FONT_FAMILY = 'MapFont, sans-serif';
    } catch (err) {
      console.warn(`[MAP-RENDER] Шрифт ${file} не зарегистрирован:`, err.message);
    }
  }
}

// ── Ассеты ──────────────────────────────────────────────────────────────────
// key → Image | null (null — файла нет; запоминается, чтобы не ходить на диск каждый кадр).
const assetCache = new Map();

function loadAsset(key) {
  if (assetCache.has(key)) {
    const v = assetCache.get(key);
    assetCache.delete(key);
    assetCache.set(key, v);   // LRU: свежие — в конец
    return v;
  }
  let img = null;
  const file = path.join(MAP_RENDER.assetsDir, `${key}.png`);
  try {
    if (fs.existsSync(file)) {
      img = new canvasLib.Image();
      img.src = fs.readFileSync(file);
    }
  } catch (err) {
    console.warn(`[MAP-RENDER] Ассет ${key} не прочитан:`, err.message);
    img = null;
  }
  assetCache.set(key, img);
  while (assetCache.size > MAP_RENDER.assetCacheLimit) assetCache.delete(assetCache.keys().next().value);
  return img;
}

function clearAssetCache() {
  assetCache.clear();
  seasonalCache.clear();
  tileCache.clear();
  framePatterns.clear();
  hillCache.clear();
  shadowCache.clear();
  outlineCache.clear();
}

// Сезон, погода и размер листа текущего кадра (рисуем синхронно — один кадр за раз).
let SEASON = null;
let WEATHER = null;
let FRAME = { w: MAP_RENDER.width, h: MAP_RENDER.height };

// key@season → перекрашенный холст (зелень по сезону); считается один раз на процесс.
const seasonalCache = new Map();

/** PNG ландшафта или декора в цветах текущего сезона. */
function seasonal(key) {
  const img = loadAsset(key);
  const look = SEASON && SEASON_LOOK[SEASON];
  if (!img || !look || (!look.pull && (look.sat ?? 1) === 1 && !look.light)) return img;
  const ck = `${key}@${SEASON}`;
  if (seasonalCache.has(ck)) return seasonalCache.get(ck);
  const cv = canvasLib.createCanvas(img.width, img.height);
  const x = cv.getContext('2d');
  x.drawImage(img, 0, 0);
  const data = x.getImageData(0, 0, img.width, img.height);
  atmosphere.recolorPixels(data.data, look);
  x.putImageData(data, 0, 0);
  seasonalCache.set(ck, cv);
  while (seasonalCache.size > MAP_RENDER.assetCacheLimit) seasonalCache.delete(seasonalCache.keys().next().value);
  return cv;
}

/** Версия набора ассетов: меняется, когда добавили или заменили PNG (для кеша file_id). */
function assetsVersion() {
  let latest = 0;
  let count = 0;
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.png')) { count++; latest = Math.max(latest, fs.statSync(p).mtimeMs); }
    }
  };
  walk(MAP_RENDER.assetsDir);
  return `${count}:${Math.round(latest)}`;
}

function isAvailable() {
  return !!canvasLib;
}

// ── Геометрия ───────────────────────────────────────────────────────────────
const S = MAP_RENDER.hexSize;
const SQ = MAP_RENDER.squash;
const SQRT3 = Math.sqrt(3);
// Верх плитки чуть больше гекса: соседние плитки перекрываются, щелей от сглаживания нет.
const SEAM_OVERLAP = 0.8;
const WATER = new Set(['river', 'sea']);

function hexPoints(x, y, size = S) {
  return [-90, -30, 30, 90, 150, 210].map((a) => {
    const rad = (a * Math.PI) / 180;
    return [x + size * Math.cos(rad), y + size * Math.sin(rad) * SQ];
  });
}

function pathPoly(ctx, pts) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

/** Детерминированный ГПСЧ (mulberry32): фон одинаков при одинаковой клетке. */
function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Квадратная бесшовная текстура сверху, сжатая по вертикали, в текущий клип вокруг (x, y).
 * Текстура привязана к сетке всей картинки, а не к клетке: соседние клетки одной местности
 * продолжают рисунок друг друга, и шва между ними нет. ox, oy — сдвиг холста-черновика.
 */
function drawTexture(ctx, terrain, x, y, ox = 0, oy = 0) {
  const pattern = layerPattern(`terrain/${terrain}`);
  if (!pattern) {
    ctx.fillStyle = TERRAIN_COLORS[terrain] || '#999999';
    ctx.fillRect(x - ox - S - 2, y - oy - S * SQ - 2, 2 * S + 4, 2 * S * SQ + 4);
    return;
  }
  drawLayer(ctx, pattern, x, y, ox, oy);
}

// key@season → PNG, уже уменьшенный до клетки и сжатый по вертикали: заливка узором из него в разы
// быстрее, чем масштабировать 512-пиксельную картинку на каждую клетку. Между кадрами кешируется
// только эта картинка: сам CanvasPattern после первого кадра рисует не то (клетки темнеют) —
// узоры создаются заново на каждый кадр (framePatterns очищается в renderMapScene).
const tileCache = new Map();
const framePatterns = new Map();

function layerPattern(key) {
  const ck = `${key}@${SEASON || ''}`;
  if (framePatterns.has(ck)) return framePatterns.get(ck);
  let tile = tileCache.get(ck);
  if (tile === undefined) {
    const src = key.startsWith('terrain/') ? seasonal(key) : loadAsset(key);
    tile = null;
    if (src) {
      tile = canvasLib.createCanvas(Math.round(2 * S), Math.round(2 * S * SQ));
      tile.getContext('2d').drawImage(src, 0, 0, tile.width, tile.height);
    }
    tileCache.set(ck, tile);
    while (tileCache.size > MAP_RENDER.assetCacheLimit) tileCache.delete(tileCache.keys().next().value);
  }
  const pattern = tile ? tile.getContext('2d').createPattern(tile, 'repeat') : null;
  framePatterns.set(ck, pattern);
  return pattern;
}

/** Бесшовный слой-узор, привязанный к сетке всей картинки, вокруг клетки (x, y) — в текущий клип. */
function drawLayer(ctx, pattern, x, y, ox = 0, oy = 0, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(-ox, -oy);
  ctx.fillStyle = pattern;
  ctx.fillRect(x - S - 2, y - S * SQ - 2, 2 * S + 4, 2 * S * SQ + 4);
  ctx.restore();
}

const FLOOD_ALPHA = 0.55;

/** Сезонные слои поверх клетки: затопленная пойма, лепестки, листья, грязь, иней заморозка. */
function drawSurfaceLayers(ctx, t) {
  if (t.flooded) {
    const flood = layerPattern('seasons/flood');
    // Полупрозрачно: сквозь воду видна трава поймы, а не ровная гладь на весь остров.
    if (flood) drawLayer(ctx, flood, t.x, t.y, 0, 0, FLOOD_ALPHA);
    else {
      ctx.fillStyle = 'rgba(90, 160, 190, 0.7)';
      ctx.fillRect(t.x - S - 2, t.y - S * SQ - 2, 2 * S + 4, 2 * S * SQ + 4);
    }
  }
  const look = SEASON && SEASON_LOOK[SEASON];
  if (look?.overlay && look.on.includes(t.terrain) && !t.flooded) {
    const img = layerPattern(look.overlay);
    if (img) drawLayer(ctx, img, t.x, t.y, 0, 0, look.alpha);
  }
  if (WEATHER === 'frost' && !WATER.has(t.terrain) && !t.flooded) {
    const frost = layerPattern('weather/frost');
    if (frost) drawLayer(ctx, frost, t.x, t.y, 0, 0, 0.2);
  }
}

// ── Фон: пергаментная карта ─────────────────────────────────────────────────
const PARCHMENT = '#e8dab8';
const INK = '84, 60, 36';

function drawBackground(ctx, scene) {
  const W = scene.width;
  const H = scene.height;
  ctx.fillStyle = PARCHMENT;
  ctx.fillRect(0, 0, W, H);
  // Мир за пределами острова — плоские выцветшие клетки, как на бумажной карте.
  // Выцветание — одним проходом на весь лист, а не на каждую клетку (их до 200).
  const context = scene.context || [];
  for (const c of context) {
    ctx.save();
    pathPoly(ctx, hexPoints(c.x, c.y, S + SEAM_OVERLAP));
    ctx.clip();
    drawTexture(ctx, c.terrain, c.x, c.y);
    if (c.flooded) {
      const flood = layerPattern('seasons/flood');
      if (flood) drawLayer(ctx, flood, c.x, c.y, 0, 0, FLOOD_ALPHA);
    }
    ctx.restore();
  }
  if (context.length) {
    ctx.save();
    ctx.globalCompositeOperation = 'saturation';
    ctx.fillStyle = 'rgba(128, 128, 128, 0.75)';
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = 'rgba(205, 170, 120, 0.35)';
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
    const cy = scene.climateCenterY ?? MAP_RENDER.originY;
    const fade = ctx.createRadialGradient(W / 2, cy, S * 4, W / 2, cy, S * 9);
    fade.addColorStop(0, 'rgba(232, 218, 184, 0.5)');
    fade.addColorStop(1, 'rgba(232, 218, 184, 0.8)');
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
    ctx.strokeStyle = `rgba(${INK}, 0.22)`;
    ctx.lineWidth = 1;
    for (const c of context) {
      pathPoly(ctx, hexPoints(c.x, c.y));
      ctx.stroke();
    }
  }
  const rand = seededRandom((Math.imul(scene.center.q, 73856093) ^ Math.imul(scene.center.r, 19349663)) >>> 0);
  // Пятна старой бумаги.
  for (let i = 0; i < 16; i++) {
    const x = rand() * W;
    const y = rand() * H;
    const r = 60 + rand() * 170;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rand() < 0.6 ? 'rgba(150, 105, 55, 0.11)' : 'rgba(255, 250, 232, 0.22)');
    g.addColorStop(1, 'rgba(150, 105, 55, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = `rgba(110, 78, 42, ${0.04 + rand() * 0.08})`;
    ctx.fillRect(rand() * W, rand() * H, 1 + rand() * 1.4, 1 + rand() * 1.4);
  }
  // Виньетка к краям листа.
  const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.72);
  v.addColorStop(0, 'rgba(90, 60, 30, 0)');
  v.addColorStop(1, 'rgba(90, 60, 30, 0.42)');
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
}

/** Мягкая тень под всем островом на «бумаге». */
function drawIslandShadow(ctx, scene) {
  ctx.save();
  ctx.shadowColor = 'rgba(45, 30, 15, 0.55)';
  ctx.shadowBlur = 26;
  ctx.shadowOffsetY = 12;
  ctx.fillStyle = 'rgba(60, 42, 24, 0.45)';
  ctx.beginPath();
  for (const t of scene.tiles) {
    hexPoints(t.x, t.y + t.elevation + MAP_RENDER.sideDepth).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  }
  ctx.fill();
  ctx.restore();
}

// ── Плитка ──────────────────────────────────────────────────────────────────
// Видимые боковые грани гекса с острой вершиной: юго-запад (к свету, светлее) и юго-восток (в тени).
const SIDE_FACES = [
  { dir: 'sw', a: 3, b: 4, tint: 'rgba(255, 240, 210, 0.07)' },
  { dir: 'se', a: 2, b: 3, tint: 'rgba(0, 0, 0, 0.30)' }
];

function edgeOf(t, dir) {
  return (t.edges || []).find((e) => e.dir === dir) || { neighbor: null };
}

function drawSides(ctx, t, pts, depth) {
  const sideImg = loadAsset(`sides/${t.side}`);
  for (const f of SIDE_FACES) {
    const A = pts[f.a];
    const B = pts[f.b];
    const face = [A, B, [B[0], B[1] + depth], [A[0], A[1] + depth]];
    ctx.save();
    pathPoly(ctx, face);
    ctx.clip();
    if (sideImg) {
      // Текстура грани идёт вдоль ребра: полоса 512×128 → параллелограмм грани.
      ctx.save();
      ctx.transform((B[0] - A[0]) / sideImg.width, (B[1] - A[1]) / sideImg.width, 0, depth / sideImg.height, A[0], A[1]);
      ctx.drawImage(sideImg, 0, 0);
      ctx.restore();
    } else {
      ctx.fillStyle = SIDE_COLORS[t.side] || SIDE_COLORS.earth;
      ctx.fillRect(Math.min(A[0], B[0]) - 1, Math.min(A[1], B[1]) - 1, Math.abs(B[0] - A[0]) + 2, depth + S);
    }
    ctx.fillStyle = f.tint;
    ctx.fillRect(Math.min(A[0], B[0]) - 1, Math.min(A[1], B[1]) - 1, Math.abs(B[0] - A[0]) + 2, depth + S);
    // Затенение к низу грани.
    const top = Math.min(A[1], B[1]);
    const g = ctx.createLinearGradient(0, top, 0, Math.max(A[1], B[1]) + depth);
    g.addColorStop(0, 'rgba(20, 10, 0, 0)');
    g.addColorStop(1, 'rgba(20, 10, 0, 0.38)');
    ctx.fillStyle = g;
    ctx.fillRect(Math.min(A[0], B[0]) - 1, top - 1, Math.abs(B[0] - A[0]) + 2, depth + S);
    ctx.restore();
  }
  // Нижнее ребро и угол между гранями.
  ctx.strokeStyle = 'rgba(40, 24, 10, 0.55)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(pts[2][0], pts[2][1] + depth);
  ctx.lineTo(pts[3][0], pts[3][1] + depth);
  ctx.lineTo(pts[4][0], pts[4][1] + depth);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(30, 18, 6, 0.25)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pts[3][0], pts[3][1]);
  ctx.lineTo(pts[3][0], pts[3][1] + depth);
  ctx.stroke();
}

function drawTile(ctx, t) {
  const pts = hexPoints(t.x, t.y);
  const depth = Math.max(6, MAP_RENDER.sideDepth + t.elevation);
  drawSides(ctx, t, pts, depth);

  // Верх: квадратная текстура сверху, сжатая по вертикали и обрезанная по гексу.
  ctx.save();
  pathPoly(ctx, hexPoints(t.x, t.y, S + SEAM_OVERLAP));
  ctx.clip();
  drawTexture(ctx, t.terrain, t.x, t.y);
  drawTransitions(ctx, t, pts);
  drawSurfaceLayers(ctx, t);
  // Один градиент на всю картинку — иначе у каждой клетки свой перепад яркости и виден шов.
  const light = ctx.createLinearGradient(0, 0, FRAME.w, FRAME.h);
  light.addColorStop(0, 'rgba(255, 250, 230, 0.16)');
  light.addColorStop(1, 'rgba(0, 0, 0, 0.14)');
  ctx.fillStyle = light;
  ctx.fillRect(t.x - S - 2, t.y - S * SQ - 2, 2 * S + 4, 2 * S * SQ + 4);
  ctx.restore();

  // Едва заметная сетка: клетки различимы, но стыки не режут картинку.
  pathPoly(ctx, pts);
  ctx.strokeStyle = `rgba(${INK}, 0.13)`;
  ctx.lineWidth = 1;
  ctx.stroke();

  // Светлая кромка обрыва — только там, где грань видна (нет соседа или он ниже).
  ctx.strokeStyle = 'rgba(255, 248, 220, 0.55)';
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  for (const f of SIDE_FACES) {
    const n = edgeOf(t, f.dir).neighbor;
    if (n && n.elevation >= t.elevation - 3) continue;
    ctx.beginPath();
    ctx.moveTo(pts[f.a][0], pts[f.a][1]);
    ctx.lineTo(pts[f.b][0], pts[f.b][1]);
    ctx.stroke();
  }
}

// ── Холм: картинка холма на клетке ──────────────────────────────────────────

/**
 * Холм в изометрии — картинка пологого холма (hills/*.png, в цветах сезона) на клетке общего
 * уровня, под объектами: край клетки не отрывается от соседей. Объекты сцена уже подняла на склон.
 * Нет PNG — мягкий затенённый бугор кодом.
 */
// asset@terrain@season@w → холм в цвете клетки (кеш между кадрами — холсты, не узоры).
const hillCache = new Map();

/**
 * Картинка холма, перекрашенная текстурой его клетки: от PNG — форма и свет, от клетки — цвет и
 * рисунок (режим «color» оставляет светотень PNG, а цвет берёт у земли).
 */
function hillImage(t, w) {
  const key = `${t.mound.asset}@${t.terrain}@${SEASON || ''}@${Math.round(w)}`;
  if (hillCache.has(key)) return hillCache.get(key);
  const src = seasonal(t.mound.asset);
  if (!src) { hillCache.set(key, null); return null; }
  const h = Math.round((src.height / src.width) * w);
  const W = Math.round(w);
  const out = canvasLib.createCanvas(W, h);
  const o = out.getContext('2d');
  o.drawImage(src, 0, 0, W, h);
  const pattern = layerPattern(`terrain/${t.terrain}`);
  if (pattern && t.mound.tint > 0) {
    const tex = canvasLib.createCanvas(W, h);
    const x = tex.getContext('2d');
    x.fillStyle = pattern;
    x.fillRect(0, 0, W, h);
    x.globalCompositeOperation = 'destination-in';
    x.drawImage(out, 0, 0);
    o.globalAlpha = t.mound.tint;
    o.globalCompositeOperation = 'color';
    o.drawImage(tex, 0, 0);
    o.globalCompositeOperation = 'soft-light';
    o.globalAlpha = t.mound.tint * 0.6;
    o.drawImage(tex, 0, 0);
    o.globalCompositeOperation = 'destination-in';
    o.globalAlpha = 1;
    o.drawImage(src, 0, 0, W, h);
  }
  // Заметнее на равнине того же цвета: светлый левый склон, тёмный правый и низ, горизонтали.
  o.globalAlpha = 1;
  o.globalCompositeOperation = 'source-atop';
  const side = o.createLinearGradient(0, 0, W, 0);
  side.addColorStop(0, 'rgba(255, 250, 220, 0.28)');
  side.addColorStop(0.45, 'rgba(255, 250, 220, 0.05)');
  side.addColorStop(0.7, 'rgba(40, 25, 10, 0.12)');
  side.addColorStop(1, 'rgba(40, 25, 10, 0.4)');
  o.fillStyle = side;
  o.fillRect(0, 0, W, h);
  const low = o.createLinearGradient(0, h * 0.6, 0, h);
  low.addColorStop(0, 'rgba(40, 25, 10, 0)');
  low.addColorStop(1, 'rgba(40, 25, 10, 0.28)');
  o.fillStyle = low;
  o.fillRect(0, 0, W, h);
  if (t.mound.contours) {
    o.strokeStyle = `rgba(${INK}, 0.3)`;
    o.lineWidth = 1.2;
    for (const [k, rx] of [[0.86, 0.36], [0.76, 0.24]]) {
      o.beginPath();
      o.ellipse(W / 2, h * k, W * rx, h * 0.07, 0, 0.08 * Math.PI, 0.92 * Math.PI);
      o.stroke();
    }
  }
  o.globalCompositeOperation = 'source-over';
  hillCache.set(key, out);
  while (hillCache.size > 64) hillCache.delete(hillCache.keys().next().value);
  return out;
}

/**
 * Холм как в Civilization — сама клетка поднимается: картинка холма в цвете клетки, шире гекса
 * (склоны уходят к соседям). Рисуется после всех клеток (иначе соседи срезали бы склоны), до объектов.
 * Нет PNG — мягкий затенённый бугор кодом.
 */
function drawMound(ctx, t) {
  const w = S * SQRT3 * t.mound.width;
  // Подножие — у переднего края клетки, вершина картинки — над серединой клетки, где стоит постройка.
  const bottom = t.y + S * SQ * 0.58;
  const img = hillImage(t, w);
  if (img) {
    // Тень холма на равнину — вправо-вниз от силуэта: холм отрывается от земли того же цвета.
    ctx.save();
    ctx.shadowColor = 'rgba(40, 25, 10, 0.5)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetX = 5;
    ctx.shadowOffsetY = 4;
    ctx.drawImage(img, t.x - img.width / 2, bottom - img.height);
    ctx.restore();
    return;
  }
  const g = ctx.createRadialGradient(t.x - w * 0.12, t.y - t.mound.height * 0.6, 2, t.x, t.y, w * 0.5);
  g.addColorStop(0, 'rgba(255, 250, 225, 0.35)');
  g.addColorStop(1, 'rgba(25, 15, 5, 0.25)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(t.x, t.y, w * 0.42, S * SQ * 0.62, 0, 0, Math.PI * 2);
  ctx.fill();
}

// ── Переходы между клетками ─────────────────────────────────────────────────
let scratch = null;

/** Полоса цвета от ребра внутрь клетки (в текущем клипе плитки). */
function band(ctx, from, to, color, t) {
  const g = ctx.createLinearGradient(from[0], from[1], to[0], to[1]);
  g.addColorStop(0, color);
  g.addColorStop(1, color.replace(/[\d.]+\)$/, '0)'));
  ctx.fillStyle = g;
  ctx.fillRect(t.x - S - 2, t.y - S * SQ - 2, 2 * S + 4, 2 * S * SQ + 4);
}

/** Текстура соседа, растворяющаяся от общего ребра внутрь клетки. */
function feather(ctx, t, terrain, from, to) {
  const W = Math.ceil(2 * S) + 4;
  const H = Math.ceil(2 * S * SQ) + 4;
  if (!scratch || scratch.width !== W || scratch.height !== H) scratch = canvasLib.createCanvas(W, H);
  const o = scratch.getContext('2d');
  o.globalCompositeOperation = 'source-over';
  o.clearRect(0, 0, W, H);
  const ox = t.x - W / 2;
  const oy = t.y - H / 2;
  drawTexture(o, terrain, t.x, t.y, ox, oy);
  o.globalCompositeOperation = 'destination-in';
  const g = o.createLinearGradient(from[0] - ox, from[1] - oy, to[0] - ox, to[1] - oy);
  // На самом ребре — ровно пополам: с обеих сторон одинаковая смесь, линии стыка нет.
  g.addColorStop(0, 'rgba(0, 0, 0, 0.5)');
  g.addColorStop(0.4, 'rgba(0, 0, 0, 0.22)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  o.fillStyle = g;
  o.fillRect(0, 0, W, H);
  o.globalCompositeOperation = 'source-over';
  ctx.drawImage(scratch, ox, oy);
}

/** Пена вдоль ребра воды, у берега: широкая мягкая полоса и тонкая линия чуть отступя. */
function foam(ctx, A, B, C) {
  ctx.lineCap = 'round';
  for (const [k, width, alpha] of [[0.05, 7, 0.22], [0.1, 1.6, 0.55]]) {
    const a = [A[0] + (C[0] - A[0]) * k, A[1] + (C[1] - A[1]) * k];
    const b = [B[0] + (C[0] - B[0]) * k, B[1] + (C[1] - B[1]) * k];
    ctx.strokeStyle = `rgba(255, 255, 255, ${alpha})`;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
  }
}

function drawTransitions(ctx, t, pts) {
  const C = [t.x, t.y];
  const tw = WATER.has(t.terrain);
  for (const e of t.edges || []) {
    const n = e.neighbor;
    if (!n) continue;
    const A = pts[e.vertices[0]];
    const B = pts[e.vertices[1]];
    const M = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
    const L = Math.hypot(C[0] - M[0], C[1] - M[1]) || 1;
    const inward = (w) => [M[0] + ((C[0] - M[0]) / L) * w, M[1] + ((C[1] - M[1]) / L) * w];
    const nw = WATER.has(n.terrain);
    const dElev = n.elevation - t.elevation;
    if (!tw && nw) { band(ctx, M, inward(15), 'rgba(226, 208, 160, 0.8)', t); continue; }      // береговой песок
    if (tw && !nw) { band(ctx, M, inward(26), 'rgba(205, 240, 255, 0.4)', t); foam(ctx, A, B, C); continue; }
    if (dElev >= 8) { band(ctx, M, inward(20), 'rgba(30, 18, 6, 0.30)', t); continue; }       // тень у подножия
    if (n.terrain !== t.terrain && dElev > -8) feather(ctx, t, n.terrain, M, inward(34));
  }
}

function drawBorders(ctx, t) {
  if (!t.borders.length) return;
  ctx.save();
  ctx.lineCap = 'round';
  // Светлая подложка, поверх — пунктир цвета киновари, как граница на старой карте.
  for (const [dash, color, width] of [[[], 'rgba(255, 248, 225, 0.55)', 6], [[9, 6], '#b8432f', 3]]) {
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    for (const b of t.borders) {
      ctx.beginPath();
      ctx.moveTo(b.x1, b.y1);
      ctx.lineTo(b.x2, b.y2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** Границы стран: полупрозрачная полоса цвета страны внутри клетки и линия по ней (своя — толще). */
function drawRealmBorders(ctx, t) {
  if (!t.realmBorders?.length) return;
  ctx.save();
  ctx.lineCap = 'round';
  for (const b of t.realmBorders) {
    const k = b.own ? 'own' : 'other';
    for (const [color, width] of [[b.band, REALM_BORDER.band[k]], ['rgba(255, 250, 240, 0.7)', REALM_BORDER.line[k] + 2], [b.color, REALM_BORDER.line[k]]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(b.x1, b.y1);
      ctx.lineTo(b.x2, b.y2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Мощёные дороги (GDD §3.9.10): кромка, камень, булыжники; разрушенные — обломки с просветами;
 * строящиеся — земляная колея с редкими камнями.
 * Каждый слой — сразу по всем дорогам, иначе кромка соседнего отрезка перечёркивает стык.
 */
function drawRoads(ctx, roads) {
  const passes = [
    ['building', ROAD.edge, ROAD.width + 3, []], ['building', ROAD.soil, ROAD.width - 1, []],
    ['building', ROAD.edge, ROAD.width - 6, [9, 17], -7], ['building', ROAD.cobble, ROAD.width - 8, [7, 19], -8],
    ['broken', ROAD.edge, ROAD.width + 1, [11, 9], 1], ['broken', ROAD.broken, ROAD.width - 4, [7, 13], -1],
    ['ready', ROAD.edge, ROAD.width + 5, []], ['ready', ROAD.stone, ROAD.width, []], ['ready', ROAD.cobble, ROAD.width - 5, [6, 3]]
  ];
  const kindOf = (road) => (road.building ? 'building' : road.broken ? 'broken' : 'ready');
  ctx.save();
  ctx.lineJoin = 'round';
  for (const [kind, color, width, dash, offset = 0] of passes) {
    ctx.lineCap = dash.length ? 'butt' : 'round';
    ctx.setLineDash(dash);
    ctx.lineDashOffset = offset;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const road of roads) if (kindOf(road) === kind) road.points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
  }
  ctx.restore();
}

// ── Объекты ─────────────────────────────────────────────────────────────────
const FALLBACK_COLORS = {
  building: '#e0574a', boss: '#7b3fa0', monster: '#c8463a', own: '#4f8fe0', ally: '#4cc35a', stranger: '#f5cf3a', enemy: '#d8342c'
};

/** PNG объекта с опорой в низ-центр; ширина по пропорциям. */
function drawSprite(ctx, img, x, y, h) {
  const w = (img.width / img.height) * h;
  ctx.drawImage(img, x - w / 2, y - h * 0.92, w, h);
}

// asset|высота|вид → спрайт монстра с контуром и свечением; считается один раз на картинку и размер.
const outlineCache = new Map();

/** Вид выделения монстра: обычный, босс или редкий. */
function monsterLook(o) {
  if (o.rare) return 'rare';
  return o.type === 'boss' ? 'boss' : 'monster';
}

/**
 * Спрайт с контуром по силуэту (как у наклейки) и свечением — монстр не сливается с землёй и
 * постройками. Холст шире спрайта на pad с каждой стороны; ox/oy — где на нём левый верх спрайта.
 */
function outlinedSprite(img, key, h, lookKey) {
  const look = MONSTER_LOOK[lookKey];
  const ck = `${key}|${Math.round(h)}|${lookKey}`;
  if (outlineCache.has(ck)) return outlineCache.get(ck);
  const w = Math.max(1, Math.round((img.width / img.height) * h));
  const hh = Math.max(1, Math.round(h));
  const pad = Math.ceil(look.width + (look.glow ? look.glow.blur : 0) + 2);
  const sil = canvasLib.createCanvas(w, hh);
  const sx = sil.getContext('2d');
  sx.drawImage(img, 0, 0, w, hh);
  sx.globalCompositeOperation = 'source-in';
  sx.fillStyle = look.outline;
  sx.fillRect(0, 0, w, hh);
  const cv = canvasLib.createCanvas(w + pad * 2, hh + pad * 2);
  const c = cv.getContext('2d');
  if (look.glow) {
    c.save();
    c.shadowColor = look.glow.color;
    c.shadowBlur = look.glow.blur;
    for (let i = 0; i < 3; i++) c.drawImage(sil, pad, pad);
    c.restore();
  }
  const steps = 16;
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    c.drawImage(sil, pad + Math.cos(a) * look.width, pad + Math.sin(a) * look.width);
  }
  c.drawImage(img, pad, pad, w, hh);
  const out = { canvas: cv, pad, w, h: hh };
  outlineCache.set(ck, out);
  while (outlineCache.size > MAP_RENDER.assetCacheLimit) outlineCache.delete(outlineCache.keys().next().value);
  return out;
}

// asset → тень-проекция силуэта (холст и точка контакта); считается один раз на картинку.
const shadowCache = new Map();

/** Картинка объекта и её высота на карте (с запасной картинкой и уменьшением молодого босса). */
function objectSprite(o) {
  let img = o.type === 'decor' ? seasonal(o.asset) : loadAsset(o.asset);
  let key = o.asset;
  let h = o.size;
  if (!img && o.fallbackAsset) {
    img = loadAsset(o.fallbackAsset);
    key = o.fallbackAsset;
    if (o.young) h = o.size * 0.7;
  } else if (!img && o.young) {
    h = o.size * 0.7;
  }
  return { img, key, h };
}

/**
 * Тень объекта на земле — проекция силуэта, как на ферме: вправо-назад от точки контакта. Рисуется
 * отдельным проходом до всех объектов — тень не ложится поверх соседей. Без PNG — мягкое пятно.
 */
function drawObjectShadow(ctx, o) {
  const { img, key, h } = objectSprite(o);
  if (!img) {
    ctx.beginPath();
    ctx.ellipse(o.x, o.y, h * 0.35, h * 0.1, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.18)';
    ctx.fill();
    return;
  }
  let sh = shadowCache.get(key);
  if (!sh) {
    sh = projectShadow(canvasLib, img, SHADOW, SHADOW.size);
    shadowCache.set(key, sh);
    while (shadowCache.size > MAP_RENDER.assetCacheLimit) shadowCache.delete(shadowCache.keys().next().value);
  }
  const w = (img.width / img.height) * h;
  ctx.save();
  ctx.globalAlpha = SHADOW.alpha;
  ctx.drawImage(sh.canvas, o.x - w / 2, o.y - h * 0.92, w * 2, h);
  ctx.restore();
}

function drawFallback(ctx, o) {
  const { x, y, size } = o;
  if (o.type === 'slime') {
    const color = FALLBACK_COLORS[o.asset.replace('slimes/', '')] || FALLBACK_COLORS.own;
    const w = size * 0.95;
    ctx.beginPath();
    ctx.moveTo(x - w / 2, y);
    ctx.bezierCurveTo(x - w / 2, y - size * 0.75, x - w / 5, y - size * 0.85, x, y - size * 0.85);
    ctx.bezierCurveTo(x + w / 5, y - size * 0.85, x + w / 2, y - size * 0.75, x + w / 2, y);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    for (const d of [-0.17, 0.17]) { ctx.beginPath(); ctx.arc(x + d * size, y - size * 0.45, size * 0.1, 0, Math.PI * 2); ctx.fill(); }
    ctx.fillStyle = '#1a1d26';
    for (const d of [-0.15, 0.19]) { ctx.beginPath(); ctx.arc(x + d * size, y - size * 0.43, size * 0.05, 0, Math.PI * 2); ctx.fill(); }
    return;
  }
  if (o.type === 'building') {
    const w = size * 0.8;
    const h = size * 0.45;
    ctx.fillStyle = '#fff3d9';
    ctx.fillRect(x - w / 2, y - h, w, h);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.12)';
    ctx.fillRect(x + w / 2 - w * 0.25, y - h, w * 0.25, h);
    ctx.beginPath();
    ctx.moveTo(x - w / 2 - 6, y - h);
    ctx.lineTo(x, y - h - size * 0.35);
    ctx.lineTo(x + w / 2 + 6, y - h);
    ctx.closePath();
    ctx.fillStyle = o.asset.endsWith('_ruins') ? '#7d7670' : (o.asset.endsWith('_site') || o.asset.includes('/site/')) ? '#c9a46a' : FALLBACK_COLORS.building;
    ctx.fill();
    return;
  }
  if (o.type === 'decor') {
    if (o.asset.startsWith('decor/mountain')) {
      ctx.beginPath();
      ctx.moveTo(x - size * 0.55, y);
      ctx.lineTo(x, y - size);
      ctx.lineTo(x + size * 0.55, y);
      ctx.closePath();
      ctx.fillStyle = '#8a857e';
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x - size * 0.16, y - size * 0.7);
      ctx.lineTo(x, y - size);
      ctx.lineTo(x + size * 0.16, y - size * 0.7);
      ctx.closePath();
      ctx.fillStyle = '#f4f4f4';
      ctx.fill();
      return;
    }
    if (o.asset.startsWith('decor/grove')) {
      ctx.fillStyle = '#7a4e2c';
      ctx.fillRect(x - 2, y - size * 0.3, 4, size * 0.3);
      ctx.beginPath();
      ctx.moveTo(x, y - size);
      ctx.lineTo(x + size * 0.3, y - size * 0.25);
      ctx.lineTo(x - size * 0.3, y - size * 0.25);
      ctx.closePath();
      ctx.fillStyle = '#2f7d45';
      ctx.fill();
      return;
    }
    // Валун холмов; прочий декор без PNG не рисуется — заглушка-клякса только мешает.
    if (/^decor\/(hill|foothill)_/.test(o.asset)) {
      ctx.beginPath();
      ctx.ellipse(x, y - size * 0.18, size * 0.28, size * 0.18, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#9c9286';
      ctx.fill();
    }
    return;
  }
  // Монстр или босс: тело-капля с глазами.
  const w = size * 0.7;
  ctx.beginPath();
  ctx.ellipse(x, y - size * 0.35, w / 2, size * 0.35, 0, 0, Math.PI * 2);
  ctx.fillStyle = o.type === 'boss' ? FALLBACK_COLORS.boss : FALLBACK_COLORS.monster;
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  for (const d of [-0.12, 0.12]) { ctx.beginPath(); ctx.arc(x + d * size, y - size * 0.45, size * 0.07, 0, Math.PI * 2); ctx.fill(); }
}

function drawObject(ctx, o) {
  // Нет своей картинки — запасная: молодой босс — взрослый спрайт ×0.7, стройка — общие леса _site.
  const { img, h } = objectSprite(o);
  if (o.self) {
    ctx.beginPath();
    ctx.ellipse(o.x, o.y, h * 0.55, h * 0.18, 0, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  const hostile = o.type === 'monster' || o.type === 'boss';
  if (hostile) {
    // Пятно и кольцо под ногами: красные, у редкого (монетный голем) — золотые.
    const look = MONSTER_LOOK[monsterLook(o)];
    ctx.beginPath();
    ctx.ellipse(o.x, o.y, h * 0.42, h * 0.13, 0, 0, Math.PI * 2);
    ctx.fillStyle = look.spot;
    ctx.fill();
    ctx.strokeStyle = look.ring;
    ctx.lineWidth = look.ringWidth;
    ctx.stroke();
  }
  if (img && (hostile || o.type === 'building')) {
    const { key } = objectSprite(o);
    const sp = outlinedSprite(img, key, h, hostile ? monsterLook(o) : 'building');
    ctx.drawImage(sp.canvas, o.x - sp.w / 2 - sp.pad, o.y - h * 0.92 - sp.pad);
  } else if (img) drawSprite(ctx, img, o.x, o.y, h);
  else drawFallback(ctx, { ...o, size: h });
  if (o.overlay) {
    const ov = loadAsset(o.overlay);
    if (ov) drawSprite(ctx, ov, o.x, o.y, h);
    else if (o.overlay === 'slimes/_outlaw') {
      ctx.fillStyle = '#d0312d';
      ctx.fillRect(o.x - h * 0.3, o.y - h * 0.55, h * 0.6, h * 0.14);
    } else if (o.overlay === 'buildings/_neglected') {
      ctx.fillStyle = 'rgba(60, 50, 40, 0.35)';
      ctx.fillRect(o.x - h * 0.45, o.y - h * 0.8, h * 0.9, h * 0.8);
    }
  }
  // Полоска здоровья босса и запас дичи — в отдельном проходе поверх всех объектов (drawObjectBars):
  // иначе декор и постройки ближе к зрителю их закрывали.
  o.barH = h;
}

/** Полоска здоровья босса и запас дичи под монстром — поверх всех объектов. */
// Цвет отношения (GDD §15.5) — те же, что у чужих слаймов.
const RELATION_COLORS = { ally: '#4cc35a', stranger: '#f5cf3a', enemy: '#d8342c' };

/** Флажок у чужой постройки: древко от (x, y) вверх на height и вымпел цвета отношения. */
function drawRelationFlag(ctx, x, y, height, color) {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#3b2a1a';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x, y - height);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x, y - height);
  ctx.lineTo(x + height * 0.6, y - height * 0.78);
  ctx.lineTo(x, y - height * 0.56);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function drawObjectBars(ctx, o) {
  // Слой top рисует полоски без drawObject — высоту фигуры берёт сам (молодой босс без своей картинки — ×0.7).
  const h = o.barH || (o.type === 'boss' || o.type === 'monster' ? objectSprite(o).h : o.size);
  if (o.type === 'building' && o.relation) drawRelationFlag(ctx, o.x + h * 0.36, o.y - h * 0.1, h * 0.45, RELATION_COLORS[o.relation]);
  if (o.type === 'boss' && o.maxHp > 0) drawHpBar(ctx, o.x, o.y - h - 8, Math.max(60, h * 0.8), o.hp / o.maxHp);
  if (o.type === 'monster' && o.reserve) drawReserveBar(ctx, o.x, o.y + h * 0.13 + 8, o.reserve);
}

function drawHpBar(ctx, x, y, w, share) {
  ctx.fillStyle = 'rgba(20, 20, 30, 0.75)';
  ctx.fillRect(x - w / 2 - 2, y - 2, w + 4, 10);
  ctx.fillStyle = '#e5533f';
  ctx.fillRect(x - w / 2, y, w * Math.max(0, Math.min(1, share)), 6);
}

// Уровень запаса: сколько делений из трёх и их цвет.
const RESERVE_BAR = {
  plenty: { n: 3, color: '#4cd964' },
  medium: { n: 2, color: '#f5c542' },
  low: { n: 1, color: '#ff5a4f' },
  depleted: { n: 0, color: null },
  out_of_season: { n: 0, color: null }
};

function drawIcon(ctx, icon) {
  const img = loadAsset(icon.asset);
  const dim = icon.level === 'depleted' || icon.level === 'out_of_season';
  const r = icon.size / 2;
  ctx.save();
  ctx.shadowColor = 'rgba(30, 20, 10, 0.45)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;
  ctx.beginPath();
  ctx.arc(icon.x, icon.y, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 252, 242, 0.96)';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = `rgba(${INK}, 0.8)`;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  if (dim) ctx.globalAlpha = 0.35;
  if (img) {
    ctx.drawImage(img, icon.x - r * 0.85, icon.y - r * 0.85, r * 1.7, r * 1.7);
  } else {
    ctx.fillStyle = '#4a5866';
    ctx.font = `bold ${Math.round(r)}px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(icon.resource.slice(0, 2).toUpperCase(), icon.x, icon.y + 1);
  }
  ctx.restore();
  drawReserveBar(ctx, icon.x, icon.y + r + 6, icon.level);
}

/**
 * Запас под значком — тёмная плашка с тремя делениями: заполненные цветом уровня (много —
 * зелёные, средне — жёлтые, мало — красные), пустые — контуром; истощено — красный крестик,
 * не сезон — пустая серая плашка. Плашка тёмная — не сливается ни с травой, ни с песком, ни с водой.
 */
function drawReserveBar(ctx, x, y, level) {
  const bar = RESERVE_BAR[level];
  if (!bar) return;
  const cell = 5;
  const gap = 2;
  const w = 3 * cell + 2 * gap + 6;
  const h = cell + 6;
  ctx.save();
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
  else ctx.rect(x - w / 2, y - h / 2, w, h);
  ctx.fillStyle = level === 'out_of_season' ? 'rgba(90, 90, 90, 0.8)' : 'rgba(28, 22, 14, 0.85)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 250, 235, 0.85)';
  ctx.lineWidth = 1;
  ctx.stroke();
  if (level === 'depleted') {
    ctx.strokeStyle = '#ff5a4f';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(x - 3, y - 2.5);
    ctx.lineTo(x + 3, y + 2.5);
    ctx.moveTo(x + 3, y - 2.5);
    ctx.lineTo(x - 3, y + 2.5);
    ctx.stroke();
  } else {
    for (let i = 0; i < 3; i++) {
      const cx = x - w / 2 + 3 + i * (cell + gap);
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(cx, y - cell / 2, cell, cell, 1.5);
      else ctx.rect(cx, y - cell / 2, cell, cell);
      if (i < bar.n) {
        ctx.fillStyle = bar.color;
        ctx.fill();
      } else {
        ctx.strokeStyle = 'rgba(255, 250, 235, 0.35)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

function drawMore(ctx, t) {
  if (!t.more) return;
  const text = `+${t.more}`;
  const x = t.x + S * 0.62;
  const y = t.y + S * SQ * 0.55;
  ctx.font = `bold 14px ${FONT_FAMILY}`;
  const w = ctx.measureText(text).width + 12;
  ctx.fillStyle = 'rgba(30, 40, 50, 0.8)';
  ctx.fillRect(x - w / 2, y - 10, w, 20);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
}

/** Координаты клетки для игрока (как в тексте бота: «x, y», sim/coords) — мелко, белым с тёмной обводкой, у заднего края клетки. */
function drawCoords(ctx, t) {
  const text = coords.text(t);
  const x = t.x;
  const y = t.y - S * SQ * COORDS.rise;
  ctx.font = `bold ${COORDS.size}px ${FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = COORDS.outline;
  ctx.strokeStyle = COORDS.stroke;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = COORDS.fill;
  ctx.fillText(text, x, y);
}

function drawLabel(ctx, l) {
  ctx.font = `italic bold 16px ${FONT_FAMILY}`;
  const w = ctx.measureText(l.text).width + 22;
  ctx.fillStyle = 'rgba(247, 239, 216, 0.95)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(l.x - w / 2, l.y - 13, w, 26, 13);
  else ctx.rect(l.x - w / 2, l.y - 13, w, 26);
  ctx.fill();
  ctx.strokeStyle = `rgba(${INK}, 0.85)`;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = '#3d2b18';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(l.text, l.x, l.y + 1);
}

/** Подпись страны за островом — плашка с рамкой и текстом цвета страны (как на карте биома). */
function drawRealmLabel(ctx, l) {
  ctx.save();
  ctx.font = `bold ${l.own ? 19 : 16}px ${FONT_FAMILY}`;
  const w = ctx.measureText(l.text).width + 22;
  ctx.globalAlpha = l.own ? 1 : 0.9;
  ctx.fillStyle = 'rgba(250, 244, 226, 0.96)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(l.x - w / 2, l.y - l.h / 2, w, l.h, 8);
  else ctx.rect(l.x - w / 2, l.y - l.h / 2, w, l.h);
  ctx.fill();
  ctx.strokeStyle = l.color;
  ctx.lineWidth = l.own ? 3 : 2;
  ctx.stroke();
  ctx.fillStyle = l.line;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(l.text, l.x, l.y + 1);
  ctx.restore();
}

// Слои картинки: all — целиком (бот); сайт рисует объекты и погоду сам (спрайты renderObjectSprite,
// частицы) между слоями ground — земля (JPEG) и top — полоски, значки, подписи, рамка (PNG с прозрачностью).
const LAYERS = new Set(['all', 'ground', 'top']);

/**
 * Картинка сцены. layer: 'all' (по умолчанию) — всё, как в боте; 'ground' — земля с тоном кадра
 * (сезон и затемнение непогодой) без объектов; 'top' — полоски, значки, подписи, плашка и рамка на
 * прозрачном фоне, без погоды (её сайт рисует частицами). all = ground + объекты + погода + top.
 * @returns {Buffer|null} JPEG (all, ground) или PNG (top); null — canvas недоступен.
 */
function renderMapScene(scene, { layer = 'all' } = {}) {
  if (!canvasLib) return null;
  if (!LAYERS.has(layer)) throw new Error(`renderMapScene: неизвестный слой ${layer}`);
  const cv = canvasLib.createCanvas(scene.width, scene.height);
  const ctx = cv.getContext('2d');
  SEASON = scene.climate?.season || null;
  WEATHER = scene.climate?.weather || null;
  FRAME = { w: scene.width, h: scene.height };
  framePatterns.clear();
  if (layer !== 'top') drawGround(ctx, scene);
  if (layer === 'all') {
    for (const row of scene.rows) for (const o of row.objects) drawObjectShadow(ctx, o);
    for (const row of scene.rows) for (const o of row.objects) drawObject(ctx, o);
  }
  if (layer === 'ground') {
    atmosphere.drawAtmosphereTint(ctx, scene);
    return cv.toBuffer('image/jpeg', { quality: MAP_RENDER.jpegQuality });
  }
  for (const row of scene.rows) for (const o of row.objects) drawObjectBars(ctx, o);
  if (layer === 'all') atmosphere.drawAtmosphere(ctx, scene, { loadAsset, seededRandom });
  for (const t of scene.tiles) for (const icon of t.icons) drawIcon(ctx, icon);
  for (const t of scene.tiles) drawMore(ctx, t);
  for (const t of scene.tiles) drawCoords(ctx, t);
  if (scene.route) drawSlimeRouteMarks(ctx, scene.route);
  for (const l of scene.labels) drawLabel(ctx, l);
  for (const l of scene.realmLabels || []) drawRealmLabel(ctx, l);
  // Широкий вид сайта (chrome: false) — без плашки и рамки: их сайт рисует поверх камеры.
  if (scene.chrome !== false) {
    atmosphere.drawClimateBadge(ctx, scene, { font: FONT_FAMILY, ink: INK });
    drawFrame(ctx, scene);
  }
  return layer === 'top' ? cv.toBuffer('image/png') : cv.toBuffer('image/jpeg', { quality: MAP_RENDER.jpegQuality });
}

/** Земля: фон, тень острова, клетки → холмы (шире клетки — поверх соседей) → границы, сзади вперёд. */
function drawGround(ctx, scene) {
  drawBackground(ctx, scene);
  drawIslandShadow(ctx, scene);
  for (const row of scene.rows) for (const t of row.tiles) drawTile(ctx, t);
  for (const row of scene.rows) for (const t of row.tiles) if (t.mound) drawMound(ctx, t);
  if (scene.roads?.length) drawRoads(ctx, scene.roads);
  for (const row of scene.rows) for (const t of row.tiles) drawRealmBorders(ctx, t);
  for (const row of scene.rows) for (const t of row.tiles) drawBorders(ctx, t);
  if (scene.route) drawSlimeRoute(ctx, scene.route);
}

// Путь слайма — как «Идти к…» на карте района (biomeMap.drawRoute): светлая подложка, красный пунктир.
const SLIME_ROUTE = Object.freeze({ color: '#c0392b', halo: 'rgba(255, 250, 235, 0.9)', width: 5, haloWidth: 11, dash: [13, 9], arrow: 11 });

function drawArrowHead(ctx, x, y, ang, size) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(ang);
  ctx.beginPath();
  ctx.moveTo(size, 0);
  ctx.lineTo(-size * 0.7, -size * 0.75);
  ctx.lineTo(-size * 0.7, size * 0.75);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/**
 * Путь слайма по окрестности (GDD §15.5): пунктир по клеткам на земле; стрелки по ходу на каждом
 * отрезке, у края острова — стрелка наружу, цель на острове — флажок (drawSlimeRouteMarks).
 * route — mapScene.routeLine.
 */
function drawSlimeRoute(ctx, route) {
  const pts = route.points;
  if (!pts || pts.length < 2) return;
  const look = SLIME_ROUTE;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const line = () => {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
  };
  ctx.strokeStyle = look.halo;
  ctx.lineWidth = look.haloWidth;
  line();
  ctx.strokeStyle = look.color;
  ctx.lineWidth = look.width;
  ctx.setLineDash(look.dash);
  line();
  ctx.restore();
}

/** Стрелки и флажок пути — поверх объектов, чтобы их не закрыли постройки и звери. */
function drawSlimeRouteMarks(ctx, route) {
  const pts = route.points;
  if (!pts || pts.length < 2) return;
  const look = SLIME_ROUTE;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.fillStyle = look.color;
  ctx.strokeStyle = look.halo;
  ctx.lineWidth = 2;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const end = i === pts.length - 1 && route.exit;
    drawArrowHead(ctx, end ? b.x : (a.x + b.x) / 2, end ? b.y : (a.y + b.y) / 2, ang, end ? look.arrow * 1.3 : look.arrow);
  }
  if (route.target) {
    const p = pts[pts.length - 1];
    ctx.strokeStyle = '#3b2a1a';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x, p.y - 44);
    ctx.stroke();
    ctx.fillStyle = look.color;
    ctx.strokeStyle = look.halo;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - 44);
    ctx.lineTo(p.x + 28, p.y - 35);
    ctx.lineTo(p.x, p.y - 26);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

// Поле вокруг объекта на его спрайте: контур и свечение монстра, пятно под ногами, запасные фигуры.
const SPRITE_PAD = 32;

/**
 * Спрайт объекта сцены для сайта (PNG с прозрачностью): part 'body' — как drawObject (пятно и кольцо
 * у монстра, контур, накладка), без кольца своего слайма (его рисует браузер); 'shadow' — тень, как
 * drawObjectShadow. Точка опоры объекта (o.x, o.y) — ровно в центре холста: браузер ставит спрайт
 * с anchor 0.5 и может сжимать и подбрасывать фигуру вокруг ног.
 * @param {{type, asset, size, fallbackAsset?, young?, rare?, overlay?, season?}} spec — mapSprites.parseSpriteQuery
 * @returns {Buffer|null} PNG; null — canvas недоступен.
 */
function renderObjectSprite(spec, part = 'body') {
  if (!canvasLib) return null;
  SEASON = spec.season || null;
  WEATHER = null;
  const o = {
    type: spec.type, asset: spec.asset, size: spec.size, fallbackAsset: spec.fallbackAsset || null,
    young: Boolean(spec.young), rare: Boolean(spec.rare), overlay: spec.overlay || null
  };
  const { img, h } = objectSprite(o);
  const w = img ? (img.width / img.height) * h : h;
  // Полуширина и полувысота от точки опоры до края всего, что рисуется (с запасом SPRITE_PAD).
  const halfW = Math.ceil((part === 'shadow' ? Math.max(1.5 * w, 0.4 * h) : Math.max(w / 2, 0.6 * h)) + SPRITE_PAD);
  const halfH = Math.ceil(h + SPRITE_PAD);
  const cv = canvasLib.createCanvas(halfW * 2, halfH * 2);
  const ctx = cv.getContext('2d');
  const at = { ...o, x: halfW, y: halfH };
  if (part === 'shadow') drawObjectShadow(ctx, at);
  else drawObject(ctx, at);
  return cv.toBuffer('image/png');
}

/** Двойная рамка листа карты. */
function drawFrame(ctx, scene) {
  ctx.strokeStyle = `rgba(${INK}, 0.85)`;
  ctx.lineWidth = 3;
  ctx.strokeRect(8, 8, scene.width - 16, scene.height - 16);
  ctx.lineWidth = 1;
  ctx.strokeRect(14, 14, scene.width - 28, scene.height - 28);
}

/** Общее для других картинок карты (карта биома): canvas, шрифт, бумага, чернила. */
function drawingKit() {
  return { canvasLib, font: FONT_FAMILY, seededRandom, PARCHMENT, INK, TERRAIN_COLORS, loadAsset };
}

module.exports = { renderMapScene, renderObjectSprite, LAYERS, isAvailable, assetsVersion, clearAssetCache, drawingKit, outlinedSprite, monsterLook, drawCoords };
