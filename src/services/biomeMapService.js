'use strict';

// Фото карты биома (GDD §15.5) для экрана «🌍 Карта биома»: клетки биома читаются раз в 10 минут,
// основа картинки рисуется раз на язык и набор клеток, на запрос — только метка слайма. Готовое
// фото запоминается как Telegram file_id под подписью «язык | клетки | клетка слайма | маршрут».

const crypto = require('crypto');
const { InputFile } = require('grammy');
const world = require('../repositories/world');
const biomeMap = require('./biomeMap');
const defaultRenderer = require('./mapRenderer');
const { translate } = require('../locales');
const { MAP_RENDER } = require('../constants/map-render');

const CELLS_TTL_MS = 10 * 60 * 1000;

/**
 * @param {object} [opts]
 * @param {object} [opts.renderer] { isAvailable, drawingKit } — подмена в тестах
 */
function createBiomeMapService({ renderer = defaultRenderer } = {}) {
  let cells = { rows: null, version: null, at: 0 };
  const bases = new Map();   // lang → { version, layout, base }
  const photos = new Map();  // signature → { fileId, at }

  async function loadCells(db) {
    if (!cells.rows || Date.now() - cells.at > CELLS_TTL_MS) {
      const rows = await world.listBiomeCells(db);
      const version = crypto.createHash('sha1')
        .update(JSON.stringify(rows.map((c) => [c.q, c.r, c.terrain, c.district_id, c.region_id]))).digest('hex');
      cells = { rows, version, at: Date.now() };
    }
    return cells;
  }

  function layoutFor(lang, { rows, version }) {
    const e = bases.get(lang);
    if (e && e.version === version) return e;
    const layout = biomeMap.buildBiomeLayout(rows, lang);
    const entry = { version, layout, base: biomeMap.drawBase(layout, renderer.drawingKit()) };
    bases.set(lang, entry);
    return entry;
  }

  /** Название биома по языку (для подписи, в том числе без картинки). */
  async function biomeName(db, lang) {
    const { rows } = await loadCells(db);
    const b = rows.find((c) => c.biome_ru || c.biome_en);
    if (!b) return '';
    return lang === 'en' ? (b.biome_en || b.biome_ru) : (b.biome_ru || b.biome_en);
  }

  /**
   * Медиа: file_id из кеша или свежий рендер. @returns {Promise<{media, signature, cached}|null>}
   * null — картинки не будет (нет canvas или мир пуст).
   */
  async function get(db, slime, lang, { fresh = false } = {}) {
    if (!renderer.isAvailable()) return null;
    const data = await loadCells(db);
    if (!data.rows.length) return null;
    const route = biomeMap.remainingRoute(slime.activity);
    const routeKey = route.map((c) => `${c.q},${c.r}`).join(';');
    const signature = crypto.createHash('sha1').update(`${lang}|${data.version}|${slime.q},${slime.r}|${routeKey}`).digest('hex');
    const hit = fresh ? null : photos.get(signature);
    if (hit && Date.now() - hit.at <= MAP_RENDER.photoCacheTtlMs) return { media: hit.fileId, signature, cached: true };
    const { layout, base } = layoutFor(lang, data);
    const kit = renderer.drawingKit();
    const cv = kit.canvasLib.createCanvas(layout.width, layout.height);
    const ctx = cv.getContext('2d');
    ctx.drawImage(base, 0, 0);
    biomeMap.drawMarker(ctx, layout, { q: slime.q, r: slime.r }, translate(lang, 'map.biome_marker'), kit, route);
    const buffer = cv.toBuffer('image/jpeg', { quality: biomeMap.BIOME_MAP.jpegQuality });
    return { media: new InputFile(buffer, 'biome.jpg'), signature, cached: false };
  }

  function remember(signature, message) {
    const sizes = message?.photo;
    const fileId = sizes && sizes.length ? sizes[sizes.length - 1].file_id : null;
    if (!signature || !fileId) return;
    photos.delete(signature);
    photos.set(signature, { fileId, at: Date.now() });
    while (photos.size > MAP_RENDER.photoCacheLimit) photos.delete(photos.keys().next().value);
  }

  function forget(signature) {
    photos.delete(signature);
  }

  return { get, remember, forget, biomeName, cacheSize: () => photos.size };
}

module.exports = { createBiomeMapService };
