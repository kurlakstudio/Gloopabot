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
const realm = require('../repositories/realm');
const { resolveGoTargets } = require('./afkService');
const { findPath } = require('../sim/pathfind');
const hex = require('../sim/hex');
const combatSim = require('../sim/combat');
const { MONSTERS } = require('../constants/monsters');
const { AFK_ROUTE } = require('../constants/map-render');
const reserves = require('../repositories/reserves');
const { RUINS } = require('../constants/ruins');
const { buildingAssets, bossCell } = require('./mapScene');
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
        .update(JSON.stringify(rows.map((c) => [c.q, c.r, c.terrain, c.district_id, c.region_id, c.starter ? 1 : 0, c.region_ru, c.region_en, c.biome_ru, c.biome_en]))).digest('hex');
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
  async function realms(db, slime, lang, areaLayout = null) {
    const data = await loadCells(db);
    if (!data.rows.length) return [];
    const layout = areaLayout || layoutFor(lang, data).layout;
    const own = await world.listRealmOwnership(db);
    const nameOf = (h) => (h?.realm_name
      ? h.realm_name
      : (h?.name ? translate(lang, 'map.realm_house', { name: h.name }) : translate(lang, 'common.house_nameless_full')));
    const houses = new Map(own.houses.map((h) => [Number(h.id), h]));
    // house — род-правитель для подписи «страна — род»; у страны без названия он уже и есть название.
    return biomeMap.buildRealms(layout, own, slime.house_id ?? null, nameOf, { q: slime.q, r: slime.r }).map((r) => {
      const h = houses.get(Number(r.rulerId));
      return { ...r, house: !h?.realm_name ? null : h.name ? translate(lang, 'map.realm_house', { name: h.name }) : translate(lang, 'common.house_nameless_full') };
    });
  }

  /**
   * Маршрут АФК слайма (GDD §15.5; только выбранного — маршруты всего рода закрывали карту): его текущий сценарий
   * (идущий сейчас, иначе первый включённый): точки «Идти к…», дела у них и путь по клеткам.
   * @returns {{slimeId, name, color, loop, stops: {q,r,acts}[], cells: {q,r}[]}[]}
   */
  async function afkRoutes(db, slime) {
    if (!slime.house_id) return [];
    const out = [];
    let terrainAt = null;
    let roads = null;
    for (const s of slime.afk && slime.state !== 'dead' ? [slime] : []) {
      const scenarios = Array.isArray(s.behavior?.scenarios) ? s.behavior.scenarios : [];
      const sc = scenarios.find((x) => x.id === s.afk_state?.scenario_id) || scenarios.find((x) => x.enabled);
      if (!sc) continue;
      const targets = await resolveGoTargets(db, { scenarios: [sc] }, s.afk_state, s);
      const origin = (s.afk_state?.scenario_id === sc.id && s.afk_state.origin) || s.autoplay_state?.origin || { q: s.q, r: s.r };
      const { stops, loop } = biomeMap.afkRoute(sc, targets, origin);
      const cells = [{ q: stops[0].q, r: stops[0].r }];
      const legs = loop ? [...stops.slice(1), stops[0]] : stops.slice(1);
      let from = stops[0];
      for (const to of legs) {
        terrainAt = terrainAt || await world.loadTerrainMap(db);
        roads = roads || await require('../repositories/roads').activeRoads(db);
        const p = findPath(from, to, terrainAt, { roads });
        cells.push(...(p ? p.path : [{ q: to.q, r: to.r }]));
        from = to;
      }
      out.push({ slimeId: s.id, name: s.name, color: AFK_ROUTE.color, loop, stops, cells });
    }
    return out;
  }

  /** Земли титулов рода (GDD §3.8.3, §15.5): граница и сколько территорий род держит. */
  async function titleLands(db, slime, lang, areaLayout = null) {
    if (!slime.house_id) return [];
    const titles = await realm.titlesOf(db, slime.house_id);
    const data = titles.length ? await loadCells(db) : null;
    if (!data?.rows.length) return [];
    const layout = areaLayout || layoutFor(lang, data).layout;
    const named = titles.map((t) => ({
      kind: t.kind, unit_id: t.unit_id,
      name: translate(lang, `map.title_${t.kind}`, { name: (lang === 'en' ? t.name_en || t.name_ru : t.name_ru || t.name_en) || '—' })
    }));
    return biomeMap.buildTitleLands(layout, named, await world.listRealmOwnership(db), slime.house_id);
  }

  /**
   * Земли чужих титулов (GDD §15.5): граница, чей титул и клетки. На карте района — только те, что в кадре.
   * @returns {{ kind, name, house, title, edges, cells: {q,r}[] }[]}  name — подпись «Графство «…» — род «…»»
   */
  async function otherTitles(db, slime, lang, areaLayout = null) {
    const titles = await realm.titlesOf(db, slime.house_id ?? null, { others: true });
    const data = titles.length ? await loadCells(db) : null;
    if (!data?.rows.length) return [];
    const layout = areaLayout || layoutFor(lang, data).layout;
    const own = await world.listRealmOwnership(db);
    const houses = new Map(own.houses.map((h) => [Number(h.id), h]));
    return titles.map((t) => {
      const title = translate(lang, `map.title_${t.kind}`, { name: (lang === 'en' ? t.name_en || t.name_ru : t.name_ru || t.name_en) || '—' });
      const h = houses.get(Number(t.house_id));
      const house = h?.name ? translate(lang, 'map.realm_house', { name: h.name }) : translate(lang, 'common.house_nameless_full');
      const [land] = biomeMap.buildTitleLands(layout, [{ kind: t.kind, unit_id: t.unit_id, name: `${title} — ${house}` }], own, t.house_id);
      return { ...land, title, house };
    }).filter((x) => x.cells.length);
  }

  const areaLayoutOf = (data, slime, lang) => biomeMap.buildAreaLayout(data.rows, lang, { q: slime.q, r: slime.r }, { starterLabel: translate(lang, 'map.biome_starter_label') });

  /**
   * Территории в радиусе карты района (GDD §15.5) — ближайшие первыми: ближайшая клетка и страна.
   * @returns {{ id, name, q, r, steps, realm: string|null, own: boolean }[]}
   */
  async function territoriesAround(db, slime, lang) {
    const { rows } = await loadCells(db);
    const near = new Map();
    for (const c of rows) {
      if (c.territory_id == null) continue;
      const steps = hex.distance(slime, c);
      if (steps > biomeMap.AREA_MAP.radius || steps >= (near.get(c.territory_id)?.steps ?? Infinity)) continue;
      near.set(c.territory_id, { id: c.territory_id, name: (lang === 'en' ? c.territory_en || c.territory_ru : c.territory_ru || c.territory_en) || '—', q: c.q, r: c.r, steps, realm: null, house: null, own: false });
    }
    const owners = new Map();
    for (const r of await realms(db, slime, lang)) for (const c of r.cells) owners.set(c.territoryId, r);
    return [...near.values()].map((t) => ({ ...t, realm: owners.get(t.id)?.name ?? null, house: owners.get(t.id)?.house ?? null, own: Boolean(owners.get(t.id)?.own) }))
      .sort((a, b) => a.steps - b.steps || a.id - b.id);
  }

  /**
   * Рейд-боссы и стражи руин в кадре карты района (GDD §15.5) — на земле страны и за ней, без тумана
   * войны; ближайшие первыми. Клетка — постоянная клетка босса на территории (как на экране «Карта»).
   * @returns {{ id, key, q, r, steps, hp, maxHp, territoryId }[]}
   */
  async function bossesInArea(db, slime, lang, areaLayout = null) {
    const alive = await reserves.listAllAliveBosses(db);
    if (!alive.length) return [];
    const data = await loadCells(db);
    if (!data.rows.length) return [];
    const layout = areaLayout || areaLayoutOf(data, slime, lang);
    const inFrame = new Set(layout.cells.filter((c) => c.x > 0 && c.x < layout.width && c.y > 0 && c.y < layout.height).map((c) => hex.key(c.q, c.r)));
    const byTerritory = new Map();
    for (const c of data.rows) {
      if (c.territory_id == null) continue;
      if (!byTerritory.has(c.territory_id)) byTerritory.set(c.territory_id, []);
      byTerritory.get(c.territory_id).push({ q: c.q, r: c.r, terrain: c.terrain });
    }
    const out = [];
    for (const b of alive) {
      const list = byTerritory.get(b.territory_id) || [];
      if (!list.some((c) => hex.distance(slime, c) <= biomeMap.AREA_MAP.radius + 3)) continue;
      const ruins = b.resource === RUINS.resource
        ? (await land.listBuildings(db, b.territory_id)).filter((x) => x.status === 'abandoned').map((x) => ({ q: x.q, r: x.r }))
        : [];
      const cell = bossCell(b, list, ruins);
      if (!cell || !inFrame.has(hex.key(cell.q, cell.r))) continue;
      out.push({
        id: Number(b.id), key: b.resource === RUINS.resource ? RUINS.boss : b.boss_key, q: cell.q, r: cell.r,
        steps: hex.distance(slime, cell), hp: Number(b.hp), maxHp: Number(b.max_hp), territoryId: Number(b.territory_id)
      });
    }
    return out.sort((a, b) => a.steps - b.steps || a.id - b.id);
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
  async function get(db, slime, lang, { fresh = false, area: inArea = false, beasts = false } = {}) {
    const drawn = await render(db, slime, lang, { cached: !fresh, area: inArea, beasts });
    if (!drawn) return null;
    if (drawn.fileId) return { media: drawn.fileId, signature: drawn.signature, cached: true };
    return { media: new InputFile(drawn.buffer, 'biome.jpg'), signature: drawn.signature, cached: false };
  }

  /**
   * Картинка биома для сайта и бота: JPEG и подпись. cached — вернуть file_id Telegram из кеша, если
   * есть (тогда buffer не рисуется). null — нет canvas или мир пуст.
   * @returns {Promise<{ buffer: Buffer|null, fileId: string|null, signature: string }|null>}
   */
  async function render(db, slime, lang, { cached = false, area: inArea = false, beasts = false } = {}) {
    if (!renderer.isAvailable()) return null;
    const data = await loadCells(db);
    if (!data.rows.length) return null;
    const areaLayout = inArea ? areaLayoutOf(data, slime, lang) : null;
    const route = biomeMap.remainingRoute(slime.activity);
    const routeKey = route.map((c) => `${c.q},${c.r}`).join(';');
    const allMarks = await houseMarks(db, slime);
    // Слой «Звери»: страны, титулы, постройки и АФК скрыты — иначе значков не видно.
    const marks = beasts ? { ...allMarks, buildings: [] } : allMarks;
    const habitat = beasts ? habitatOf(data.rows, slime, allMarks) : null;
    const marksKey = JSON.stringify([marks.slimes, marks.buildings]);
    const countries = beasts ? [] : await realms(db, slime, lang, areaLayout);
    const realmsKey = JSON.stringify(countries.map((r) => [r.rulerId, r.name, r.own, r.cells.map((c) => `${c.q},${c.r}`).join(';')]));
    const titles = beasts ? [] : await titleLands(db, slime, lang, areaLayout);
    const others = beasts ? [] : await otherTitles(db, slime, lang, areaLayout);
    const titlesKey = JSON.stringify([titles.map((x) => [x.name, x.free.map((c) => [Math.round(c.x), Math.round(c.y)])]), others.map((x) => x.name)]);
    const afk = beasts ? [] : await afkRoutes(db, slime);
    const afkKey = JSON.stringify(afk.map((a) => [a.color, a.loop, a.cells.map((c) => `${c.q},${c.r}`).join(';'), a.stops.map((st) => st.acts.map((x) => x.asset))]));
    // Боссы — только на карте района; здоровье на картинке не рисуется и в подпись не входит.
    const bosses = inArea ? await bossesInArea(db, slime, lang, areaLayout) : [];
    const bossKey = bosses.length ? `|b${JSON.stringify(bosses.map((b) => [b.key, b.q, b.r]))}` : '';
    const signature = crypto.createHash('sha1')
      .update(`${inArea ? 'area|' : ''}${lang}|${data.version}|${slime.q},${slime.r}|${routeKey}|${marksKey}|${realmsKey}|${afkKey}|${titlesKey}${habitat ? `|${JSON.stringify([...habitat])}` : ''}${bossKey}`).digest('hex');
    const hit = cached ? photos.get(signature) : null;
    if (hit && Date.now() - hit.at <= MAP_RENDER.photoCacheTtlMs) return { buffer: null, fileId: hit.fileId, signature };
    const kit = renderer.drawingKit();
    // Основа карты района своя у каждой клетки — не хранится, рисуется вместе с метками.
    const { layout, base } = inArea ? { layout: areaLayout, base: biomeMap.drawBase(areaLayout, kit) } : layoutFor(lang, data);
    const cv = kit.canvasLib.createCanvas(layout.width, layout.height);
    const ctx = cv.getContext('2d');
    ctx.drawImage(base, 0, 0);
    biomeMap.drawMarker(ctx, layout, { q: slime.q, r: slime.r }, translate(lang, 'map.biome_marker'), kit, route, marks, countries, afk, titles, habitat, others, bosses);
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

  /**
   * Ареалы в кадре карты района (GDD §15.6): Map(ключ клетки → виды в текущий сезон). Чужой город не
   * учитывается — пустая клетка выдала бы ратушу в тумане; в своём городе зверей нет.
   */
  function habitatOf(rows, slime, marks, now = new Date()) {
    const towns = new Set(marks.buildings.filter((b) => b.asset?.includes('town_hall') && !b.site).map((b) => hex.key(b.q, b.r)));
    const out = new Map();
    for (const c of rows) {
      if (hex.distance(slime, c) > biomeMap.AREA_MAP.radius + 2) continue;
      const kinds = combatSim.monstersAt({
        terrain: c.terrain, isStarterZone: c.starter, regionKey: c.region_key, town: towns.has(hex.key(c.q, c.r)), now
      });
      if (kinds.length) out.set(hex.key(c.q, c.r), kinds);
    }
    return out;
  }

  /**
   * Кто водится в радиусе карты района — ближайшие первыми: вид и ближайшая клетка.
   * @returns {{ key, q, r, steps, rare }[]}
   */
  async function beastsAround(db, slime, now = new Date()) {
    const { rows } = await loadCells(db);
    const habitat = habitatOf(rows, slime, await houseMarks(db, slime), now);
    const near = new Map();
    for (const c of rows) {
      const steps = hex.distance(slime, c);
      if (steps > biomeMap.AREA_MAP.radius) continue;
      for (const key of habitat.get(hex.key(c.q, c.r)) || []) {
        if (steps < (near.get(key)?.steps ?? Infinity)) near.set(key, { key, q: c.q, r: c.r, steps, rare: MONSTERS[key].rarity != null });
      }
    }
    return [...near.values()].sort((a, b) => a.steps - b.steps);
  }

  // «Карта района» — тот же сервис для showPhotoScreen, другая картинка.
  const area = { get: (db, slime, lang, opts = {}) => get(db, slime, lang, { ...opts, area: true }), remember, forget };
  const beasts = { get: (db, slime, lang, opts = {}) => get(db, slime, lang, { ...opts, area: true, beasts: true }), remember, forget };

  return { area, beasts, beastsAround, bossesInArea, territoriesAround, get, render, renderGuest, remember, forget, biomeName, houseMarks, realms, afkRoutes, titleLands, otherTitles, cacheSize: () => photos.size };
}

module.exports = { createBiomeMapService };
