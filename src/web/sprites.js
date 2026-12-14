'use strict';

// Спрайты карты для сайта (docs/tech/web-client-v2.md §6–7): те же PNG, что у карты бота
// (src/images/map, docs/art/map-assets.md), но уменьшенные под браузер. Исходники — 512 px, 28 МБ
// на всё; браузеру нужно 64–256 px. Уменьшаем через node-canvas один раз и держим в памяти;
// без canvas отдаём исходник. Адрес с ?v=<версия ассетов> кэшируется на год.

const fs = require('fs');
const path = require('path');
const { MAP_RENDER } = require('../constants/map-render');

let canvasLib = null;
try { canvasLib = require('canvas'); } catch (err) { canvasLib = null; }

/** Допустимые размеры (сторона в px): меньше вариантов — меньше кэш. */
const SIZES = Object.freeze([64, 128, 256, 512]);
const CACHE_LIMIT = 400;
const cache = new Map();

/** Путь ключа внутри каталога ассетов; null — недопустимый ключ (только буквы, цифры, _ и /). */
function fileOf(key) {
  if (!/^[a-z0-9_]+(\/[a-z0-9_]+){0,2}$/.test(key)) return null;
  const file = path.join(MAP_RENDER.assetsDir, `${key}.png`);
  return file.startsWith(MAP_RENDER.assetsDir + path.sep) && fs.existsSync(file) ? file : null;
}

/** Ближайший допустимый размер не меньше запрошенного. */
function sizeOf(s) {
  const n = Number(s) || 128;
  return SIZES.find((x) => x >= n) || SIZES[SIZES.length - 1];
}

/** PNG ключа key стороной size (пропорции сохраняются). null — файла нет. */
function spritePng(key, size) {
  const file = fileOf(key);
  if (!file) return null;
  const id = `${key}@${size}`;
  if (cache.has(id)) return cache.get(id);
  let buf = fs.readFileSync(file);
  if (canvasLib && size < 512) {
    try {
      const img = new canvasLib.Image();
      img.src = buf;
      const k = size / Math.max(img.width, img.height);
      const w = Math.max(1, Math.round(img.width * k));
      const h = Math.max(1, Math.round(img.height * k));
      const c = canvasLib.createCanvas(w, h);
      const ctx = c.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      buf = c.toBuffer('image/png');
    } catch (err) {
      console.warn(`[WEB] Спрайт ${key} не уменьшен:`, err.message);
    }
  }
  cache.set(id, buf);
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  return buf;
}

/** Обработчик GET /api/sprite/<key>.png?s=<размер>&v=<версия>. */
function spriteHandler(version) {
  return (req, res) => {
    const key = String(req.params[0] || '');
    const buf = spritePng(key, sizeOf(req.query.s));
    if (!buf) return res.status(404).json({ error: 'not_found' });
    res.set('Cache-Control', req.query.v === version() ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
    res.type('image/png');
    return res.send(buf);
  };
}

module.exports = { spritePng, spriteHandler, sizeOf, fileOf, SIZES };
