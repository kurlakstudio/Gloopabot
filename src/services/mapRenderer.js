'use strict';

// Рендер картинки окрестности слайма (изометрия, docs/art/map-assets.md) из сцены mapScene.
// Рисует синхронно в главном потоке: 19 гексов — десятки миллисекунд. PNG-ассеты необязательны:
// нет файла — цветная заливка или простая фигура. Эмодзи на canvas не рисуются (правило Farm-tg).

const fs = require('fs');
const path = require('path');
const {
  MAP_RENDER, TERRAIN_COLORS, SIDE_COLORS
} = require('../constants/map-render');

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

function hexPoints(x, y) {
  return [-90, -30, 30, 90, 150, 210].map((a) => {
    const rad = (a * Math.PI) / 180;
    return [x + S * Math.cos(rad), y + S * Math.sin(rad) * SQ];
  });
}

function pathPoly(ctx, pts) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

// ── Плитка ──────────────────────────────────────────────────────────────────
function drawTile(ctx, t) {
  const pts = hexPoints(t.x, t.y);
  const depth = Math.max(6, MAP_RENDER.sideDepth + t.elevation);
  // Боковые грани: вершины 1→2→3→4 (правый бок, низ, левый бок), опущенные на depth.
  const front = [pts[1], pts[2], pts[3], pts[4]];
  const side = [...front, ...[...front].reverse().map(([x, y]) => [x, y + depth])];
  const sideImg = loadAsset(`sides/${t.side}`);
  ctx.save();
  pathPoly(ctx, side);
  ctx.clip();
  if (sideImg) {
    ctx.drawImage(sideImg, t.x - S, pts[1][1], 2 * S, depth + S * SQ);
  } else {
    ctx.fillStyle = SIDE_COLORS[t.side] || SIDE_COLORS.earth;
    ctx.fillRect(t.x - S, pts[0][1], 2 * S, depth + 2 * S);
  }
  // Правая грань темнее: свет сверху-слева.
  pathPoly(ctx, [pts[1], pts[2], [pts[2][0], pts[2][1] + depth], [pts[1][0], pts[1][1] + depth]]);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
  ctx.fill();
  ctx.restore();

  // Верх: квадратная текстура сверху, сжатая по вертикали и обрезанная по гексу.
  const top = loadAsset(`terrain/${t.terrain}`);
  ctx.save();
  pathPoly(ctx, pts);
  ctx.clip();
  if (top) {
    ctx.translate(t.x, t.y);
    ctx.scale(1, SQ);
    ctx.drawImage(top, -S, -S, 2 * S, 2 * S);
  } else {
    ctx.fillStyle = TERRAIN_COLORS[t.terrain] || '#999999';
    ctx.fill();
  }
  ctx.restore();
  pathPoly(ctx, pts);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function drawBorders(ctx, t) {
  if (!t.borders.length) return;
  ctx.save();
  ctx.setLineDash([9, 6]);
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#ff7a2f';
  ctx.lineWidth = 3.5;
  for (const b of t.borders) {
    ctx.beginPath();
    ctx.moveTo(b.x1, b.y1);
    ctx.lineTo(b.x2, b.y2);
    ctx.stroke();
  }
  ctx.restore();
}

// ── Объекты ─────────────────────────────────────────────────────────────────
const FALLBACK_COLORS = {
  building: '#e0574a', boss: '#7b3fa0', monster: '#c8463a', self: '#2fc79a', house: '#4f8fe0', other: '#f08a3c'
};

/** PNG объекта с опорой в низ-центр; ширина по пропорциям. */
function drawSprite(ctx, img, x, y, h) {
  const w = (img.width / img.height) * h;
  ctx.drawImage(img, x - w / 2, y - h * 0.92, w, h);
}

function drawShadow(ctx, x, y, w) {
  ctx.beginPath();
  ctx.ellipse(x, y, w / 2, w / 7, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.18)';
  ctx.fill();
}

function drawFallback(ctx, o) {
  const { x, y, size } = o;
  if (o.type === 'slime') {
    const color = o.self ? FALLBACK_COLORS.self : o.asset.endsWith('house') ? FALLBACK_COLORS.house : FALLBACK_COLORS.other;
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
    ctx.fillStyle = o.asset.endsWith('_ruins') ? '#7d7670' : o.asset.endsWith('_site') ? '#c9a46a' : FALLBACK_COLORS.building;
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
  // Молодой босс без своего PNG — взрослый спрайт (или заглушка) в масштабе 0.7.
  let img = loadAsset(o.asset);
  let h = o.size;
  if (!img && o.young) {
    img = o.fallbackAsset ? loadAsset(o.fallbackAsset) : null;
    h = o.size * 0.7;
  }
  if (o.type !== 'decor') drawShadow(ctx, o.x, o.y, h * 0.7);
  if (o.self) {
    ctx.beginPath();
    ctx.ellipse(o.x, o.y, h * 0.55, h * 0.18, 0, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  if (o.type === 'monster' || o.type === 'boss') {
    ctx.beginPath();
    ctx.ellipse(o.x, o.y, h * 0.42, h * 0.13, 0, 0, Math.PI * 2);
    ctx.strokeStyle = '#ff4d4d';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  if (img) drawSprite(ctx, img, o.x, o.y, h);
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
  if (o.type === 'boss' && o.maxHp > 0) drawHpBar(ctx, o.x, o.y - h - 8, Math.max(60, h * 0.8), o.hp / o.maxHp);
}

function drawHpBar(ctx, x, y, w, share) {
  ctx.fillStyle = 'rgba(20, 20, 30, 0.75)';
  ctx.fillRect(x - w / 2 - 2, y - 2, w + 4, 10);
  ctx.fillStyle = '#e5533f';
  ctx.fillRect(x - w / 2, y, w * Math.max(0, Math.min(1, share)), 6);
}

function drawIcon(ctx, icon) {
  const img = loadAsset(icon.asset);
  const dim = icon.level === 'depleted' || icon.level === 'out_of_season';
  const r = icon.size / 2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(icon.x, icon.y, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(40, 50, 60, 0.35)';
  ctx.lineWidth = 1;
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
  // Уровень запаса: 3/2/1 точки.
  const dots = { plenty: 3, medium: 2, low: 1 }[icon.level] || 0;
  for (let i = 0; i < dots; i++) {
    ctx.beginPath();
    ctx.arc(icon.x + (i - (dots - 1) / 2) * 7, icon.y + r + 5, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = '#2f9e5a';
    ctx.fill();
  }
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

function drawLabel(ctx, l) {
  ctx.font = `bold 16px ${FONT_FAMILY}`;
  const w = ctx.measureText(l.text).width + 20;
  ctx.fillStyle = 'rgba(255, 252, 240, 0.88)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(l.x - w / 2, l.y - 13, w, 26, 13);
  else ctx.rect(l.x - w / 2, l.y - 13, w, 26);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 122, 47, 0.8)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = '#2a3946';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(l.text, l.x, l.y + 1);
}

/**
 * Картинка сцены. @returns {Buffer|null} JPEG; null — canvas недоступен.
 */
function renderMapScene(scene) {
  if (!canvasLib) return null;
  const cv = canvasLib.createCanvas(scene.width, scene.height);
  const ctx = cv.getContext('2d');
  const bg = loadAsset('ui/background');
  if (bg) ctx.drawImage(bg, 0, 0, scene.width, scene.height);
  else {
    ctx.fillStyle = '#d6e9f3';
    ctx.fillRect(0, 0, scene.width, scene.height);
  }
  for (const row of scene.rows) {
    for (const t of row.tiles) drawTile(ctx, t);
    for (const t of row.tiles) drawBorders(ctx, t);
    for (const o of row.objects) drawObject(ctx, o);
  }
  for (const t of scene.tiles) for (const icon of t.icons) drawIcon(ctx, icon);
  for (const t of scene.tiles) drawMore(ctx, t);
  for (const l of scene.labels) drawLabel(ctx, l);
  return cv.toBuffer('image/jpeg', { quality: MAP_RENDER.jpegQuality });
}

module.exports = { renderMapScene, isAvailable, assetsVersion, clearAssetCache };
