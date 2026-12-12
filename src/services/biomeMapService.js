'use strict';

// Фото карты биома (GDD §15.5) для экрана «🌍 Карта биома»: клетки биома читаются раз в 10 минут,
// основа картинки рисуется раз на язык и набор клеток, на запрос — только метка слайма. Готовое
// фото запоминается как Telegram file_id под подписью «язык | клетки | клетка слайма | маршрут | род |
// страны». Страны (заливка, граница, название) рисуются на каждый запрос поверх основы.

const crypto = require('crypto');
const { InputFile } = require('grammy');
const world = require('../repositories/world');
const players = require('../repositories/players');
const land = require('../repositories/land');
const { resolveGoTargets } = require('./afkService');
const { findPath } = require('../sim/pathfind');
const { AFK_ROUTE } = require('../constants/map-render');
const { buildingAssets } = require('./mapScene');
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
        .update(JSON.stringify(rows.map((c) => [c.q, c.r, c.terrain, c.district_id, c.region_id, c.starter ? 1 : 0]))).digest('hex');
      cells = { rows, version, at: Date.now() };
    }
    return cells;
  }

  function layoutFor(lang, { rows, version }) {
    const e = bases.get(lang);
    if (e && e.version === version) return e;
    const layout = biomeMap.buildBiomeLayout(rows, lang, { starterLabel: translate(lang, 'map.biome_starter_label') });
    // Основа рисуется при первом показе картинки: странам (текст для незрячих) нужна только раскладка.
    let base = null;
    const entry = { version, layout, get base() { return base || (base = biomeMap.drawBase(layout, renderer.drawingKit())); } };
    bases.set(lang, entry);
    return entry;
  }

  /**
   * Род на карте: другие слаймы рода и постройки рода со стройками.
   * @returns {{ slimes: {q,r}[], buildings: {q,r,asset,site}[], counts: {slimes, buildings, sites} }}
   */
  async function houseMarks(db, slime) {
    if (!slime.house_id) return { slimes: [], buildings: [], counts: { slimes: 0, buildings: 0, sites: 0 } };
    const mates = (await players.listSlimesOfHouse(db, slime.house_id))
      .filter((s) => s.id !== slime.id && s.state !== 'dead')
      .map((s) => ({ q: s.q, r: s.r }));
    const buildings = [];
    for (const b of await land.listHouseBuildings(db, slime.house_id)) {
      const a = buildingAssets(b);
      if (a) buildings.push({ q: b.q, r: b.r, asset: a.asset, ...(a.fallback ? { fallback: a.fallback } : {}), site: b.status === 'site' });
    }
    return {
      slimes: mates,
      buildings,
      counts: { slimes: mates.length, buildings: buildings.filter((b) => !b.site).length, sites: buildings.filter((b) => b.site).length }
    };
  }

  /**
   * Страны на карте (GDD §15.5): правитель, название, своя ли, клетки и граница.
   * Название — realm_name правителя; нет — «род «имя рода»» (имя рода или первого слайма).
   */
  async function realms(db, slime, lang) {
    const data = await loadCells(db);
    if (!data.rows.length) return [];
    const { layout } = layoutFor(lang, data);
    const own = await world.listRealmOwnership(db);
    const nameOf = (h) => (h?.realm_name
      ? h.realm_name
      : (h?.name ? translate(lang, 'map.realm_house', { name: h.name }) : translate(lang, 'common.house_nameless_full')));
    return biomeMap.buildRealms(layout, own, slime.house_id ?? null, nameOf, { q: slime.q, r: slime.r });
  }

  /**
   * Маршруты АФК рода (GDD §15.5): у каждого живого слайма рода в АФК — его текущий сценарий
   * (идущий сейчас, иначе первый включённый): точки «Идти к…», дела у них и путь по клеткам.
   * @returns {{slimeId, name, color, loop, stops: {q,r,acts}[], cells: {q,r}[]}[]}
   */
  async function afkRoutes(db, slime) {
    if (!slime.house_id) return [];
    const mates = (await players.listSlimesOfHouse(db, slime.house_id)).filter((s) => s.afk && s.state !== 'dead');
    const out = [];
    let terrainAt = null;
    for (const [idx, s] of mates.entries()) {
      const scenarios = Array.isArray(s.behavior?.scenarios) ? s.behavior.scenarios : [];
      const sc = scenarios.find((x) => x.id === s.afk_state?.scenario_id) || scenarios.find((x) => x.enabled);
      if (!sc) continue;
      const targets = await resolveGoTargets(db, { scenarios: [sc] }, s.afk_state, s);
      const origin = (s.afk_state?.scenario_id === sc.id && s.afk_state.origin) || { q: s.q, r: s.r };
      const { stops, loop } = biomeMap.afkRoute(sc, targets, origin);
      const cells = [{ q: stops[0].q, r: stops[0].r }];
      const legs = loop ? [...stops.slice(1), stops[0]] : stops.slice(1);
      let from = stops[0];
      for (const to of legs) {
        terrainAt = terrainAt || await world.loadTerrainMap(db);
        const p = findPath(from, to, terrainAt);
        cells.push(...(p ? p.path : [{ q: to.q, r: to.r }]));
        from = to;
      }
      out.push({ slimeId: s.id, name: s.name, color: AFK_ROUTE.colors[idx % AFK_ROUTE.colors.length], loop, stops, cells });
    }
    return out;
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
    const drawn = await render(db, slime, lang, { cached: !fresh });
    if (!drawn) return null;
    if (drawn.fileId) return { media: drawn.fileId, signature: drawn.signature, cached: true };
    return { media: new InputFile(drawn.buffer, 'biome.jpg'), signature: drawn.signature, cached: false };
  }

  /**
   * Картинка биома для сайта и бота: JPEG и подпись. cached — вернуть file_id Telegram из кеша, если
   * есть (тогда buffer не рисуется). null — нет canvas или мир пуст.
   * @returns {Promise<{ buffer: Buffer|null, fileId: string|null, signature: string }|null>}
   */
  async function render(db, slime, lang, { cached = false } = {}) {
    if (!renderer.isAvailable()) return null;
    const data = await loadCells(db);
    if (!data.rows.length) return null;
    const route = biomeMap.remainingRoute(slime.activity);
    const routeKey = route.map((c) => `${c.q},${c.r}`).join(';');
    const marks = await houseMarks(db, slime);
    const marksKey = JSON.stringify([marks.slimes, marks.buildings]);
    const countries = await realms(db, slime, lang);
    const realmsKey = JSON.stringify(countries.map((r) => [r.rulerId, r.name, r.own, r.cells.map((c) => `${c.q},${c.r}`).join(';')]));
    const afk = await afkRoutes(db, slime);
    const afkKey = JSON.stringify(afk.map((a) => [a.color, a.loop, a.cells.map((c) => `${c.q},${c.r}`).join(';'), a.stops.map((st) => st.acts.map((x) => x.asset))]));
    const signature = crypto.createHash('sha1')
      .update(`${lang}|${data.version}|${slime.q},${slime.r}|${routeKey}|${marksKey}|${realmsKey}|${afkKey}`).digest('hex');
    const hit = cached ? photos.get(signature) : null;
    if (hit && Date.now() - hit.at <= MAP_RENDER.photoCacheTtlMs) return { buffer: null, fileId: hit.fileId, signature };
    const { layout, base } = layoutFor(lang, data);
    const kit = renderer.drawingKit();
    const cv = kit.canvasLib.createCanvas(layout.width, layout.height);
    const ctx = cv.getContext('2d');
    ctx.drawImage(base, 0, 0);
    biomeMap.drawMarker(ctx, layout, { q: slime.q, r: slime.r }, translate(lang, 'map.biome_marker'), kit, route, marks, countries, afk);
    return { buffer: cv.toBuffer('image/jpeg', { quality: biomeMap.BIOME_MAP.jpegQuality }), fileId: null, signature };
  }

  /**
   * Карта биома для гостя сайта (GDD §13.8, §1.5): основа и страны (все — чужие), без метки, рода и
   * маршрутов. null — нет canvas или мир пуст.
   * @returns {Promise<{ buffer: Buffer, signature: string }|null>}
   */
  async function renderGuest(db, lang) {
    if (!renderer.isAvailable()) return null;
    const data = await loadCells(db);
    if (!data.rows.length) return null;
    const { layout, base } = layoutFor(lang, data);
    const countries = await realms(db, { house_id: null, q: 0, r: 0 }, lang);
    const realmsKey = JSON.stringify(countries.map((r) => [r.rulerId, r.name, r.cells.map((c) => `${c.q},${c.r}`).join(';')]));
    const signature = crypto.createHash('sha1').update(`guest|${lang}|${data.version}|${realmsKey}`).digest('hex');
    const kit = renderer.drawingKit();
    const cv = kit.canvasLib.createCanvas(layout.width, layout.height);
    const ctx = cv.getContext('2d');
    ctx.drawImage(base, 0, 0);
    biomeMap.drawRealms(ctx, layout, countries, kit);
    return { buffer: cv.toBuffer('image/jpeg', { quality: biomeMap.BIOME_MAP.jpegQuality }), signature };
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

  return { get, render, renderGuest, remember, forget, biomeName, houseMarks, realms, afkRoutes, cacheSize: () => photos.size };
}

module.exports = { createBiomeMapService };
