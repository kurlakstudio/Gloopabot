'use strict';

// Фото экрана «Карта» (GDD §15.5): данные окрестности → сцена → JPEG → Telegram.
// Готовая картинка запоминается как Telegram file_id под подписью сцены (как coopHousesPhoto в
// Farm-tg): повторный вход в ту же обстановку не рисует заново и не заливает файл.

const crypto = require('crypto');
const { InputFile } = require('grammy');
const neighbourhood = require('../repositories/neighbourhood');
const { withRelations, withBuildingRelations } = require('../repositories/relations');
const world = require('../repositories/world');
const land = require('../repositories/land');
const roadService = require('./roadService');
const hex = require('../sim/hex');
const players = require('../repositories/players');
const mapScene = require('./mapScene');
const { territoryRulers, remainingRoute } = require('./biomeMap');
const { translate } = require('../locales');
const defaultRenderer = require('./mapRenderer');
const { MAP_RENDER, MAP_VIEWS } = require('../constants/map-render');

const ASSETS_VERSION_TTL_MS = 60 * 1000;

/**
 * @param {object} [opts]
 * @param {object} [opts.renderer] { renderMapScene, isAvailable, assetsVersion } — подмена в тестах
 * @param {() => Date} [opts.now]
 */
function createMapPhotoService({ renderer = defaultRenderer, now = () => new Date() } = {}) {
  const cache = new Map();   // signature → { fileId, at }; LRU по порядку вставки
  let assets = { version: null, at: 0 };

  function assetsVersion() {
    const t = Date.now();
    if (assets.version === null || t - assets.at > ASSETS_VERSION_TTL_MS) {
      assets = { version: renderer.assetsVersion(), at: t };
    }
    return assets.version;
  }

  function cachedFileId(signature) {
    const e = cache.get(signature);
    if (!e) return null;
    if (Date.now() - e.at > MAP_RENDER.photoCacheTtlMs) { cache.delete(signature); return null; }
    cache.delete(signature);
    cache.set(signature, e);
    return e.fileId;
  }

  /**
   * Сцена окрестности слайма; view — MAP_VIEWS.bot (картинка бота) или MAP_VIEWS.wide (живая карта сайта).
   * route — оставшиеся клетки пути слайма (пунктир на картинке бота; сайт рисует путь сам).
   */
  async function sceneFor(db, slime, lang, view = MAP_VIEWS.bot, { route = null } = {}) {
    const { q, r } = slime;
    const radius = view.radius;
    // Клетки — с запасом до края кадра (фон-карта); постройки, слаймы и запасы — только острова.
    const cells = await neighbourhood.listCellsAround(db, q, r, view.contextRadius);
    const buildings = await withBuildingRelations(db, slime.house_id, await neighbourhood.listBuildingsAround(db, q, r, radius));
    const slimes = await withRelations(db, slime.house_id, await neighbourhood.listSlimesAround(db, q, r, radius));
    const inner = cells.filter((c) => hex.distance({ q, r }, c) <= radius);
    const territories = await neighbourhood.territoriesInfo(db, inner.map((c) => c.territory_id));
    // Рейд-босс стоит на постоянной клетке своей территории (не «ходит» за слаймом): сцене нужны
    // все клетки территории и её руины, а не только видимые.
    for (const [tid, info] of Object.entries(territories)) {
      if (!info.bosses?.length) continue;
      info.cells = await world.listTerritoryCells(db, tid);
      info.ruins = (await land.listBuildings(db, tid)).filter((b) => b.status === 'abandoned').map((b) => ({ q: b.q, r: b.r }));
    }
    // Страны видимых территорий — для границ стран (GDD §15.5).
    // Название страны — realm_name правителя, без него — «род «имя рода»», у рода без имени — «безфамильный род».
    const { owner, selfRuler, byId } = territoryRulers(await world.listRealmOwnership(db), slime.house_id ?? null);
    const nameOf = (h) => (h?.realm_name ? h.realm_name : (h?.name ? translate(lang, 'map.realm_house', { name: h.name }) : translate(lang, 'common.house_nameless_full')));
    const realms = {};
    for (const c of inner) {
      const ruler = c.territory_id != null ? owner.get(Number(c.territory_id)) : null;
      if (ruler != null) realms[c.territory_id] = { rulerId: ruler, own: ruler === selfRuler, name: nameOf(byId.get(ruler)) };
    }
    const me = slimes.find((s) => s.id === slime.id);
    // Туман войны (GDD §15.6): в широкой сцене сайта клетки дальше поля зрения рода — только ландшафт;
    // чужие постройки и слаймы оттуда не отдаются вовсе. Сцена бота (радиус 2 вокруг слайма) — целиком
    // в поле зрения, её картинка не меняется.
    let hidden = new Set();
    let shownBuildings = buildings;
    let shownSlimes = slimes;
    let roads = await roadService.forMap(db, { q, r }, radius);
    if (view.radius > MAP_VIEWS.bot.radius && slime.house_id != null) {
      const { visionOf } = require('../views/worldView');
      const own = await players.listSlimesOfHouse(db, slime.house_id);
      const seen = visionOf(own);
      hidden = new Set(inner.filter((c) => !seen.has(hex.key(c.q, c.r))).map((c) => hex.key(c.q, c.r)));
      shownBuildings = buildings.filter((b) => b.house_id === slime.house_id || !hidden.has(hex.key(b.q, b.r)));
      roads = roads.filter((x) => x.house_id === slime.house_id || [x.a, x.b].some((c) => seen.has(hex.key(c.q, c.r))));
      shownSlimes = slimes.filter((s) => s.house_id === slime.house_id || !hidden.has(hex.key(s.q, s.r)));
    }
    return mapScene.buildMapScene({
      center: { q, r }, self: { id: slime.id, house_id: slime.house_id, temperament: slime.temperament }, selfOutlaw: !!me?.outlaw,
      cells, buildings: shownBuildings, slimes: shownSlimes.filter((s) => s.id !== slime.id), territories, realms, roads, lang, now: now(), view, hidden, route
    });
  }

  /**
   * Медиа для экрана: file_id из кеша или свежий рендер.
   * @returns {Promise<{media, signature, cached: boolean}|null>} null — картинки не будет (нет canvas)
   */
  async function get(db, slime, lang, { fresh = false } = {}) {
    if (!renderer.isAvailable()) return null;
    // Путь «Идти к…», шага АФК, самоиграйки, указа — пунктиром по окрестности (GDD §15.5).
    const scene = await sceneFor(db, slime, lang, MAP_VIEWS.bot, { route: remainingRoute(slime.activity) });
    const signature = crypto.createHash('sha1')
      .update(`${lang}|${assetsVersion()}|${mapScene.sceneSignature(scene)}`).digest('hex');
    const fileId = fresh ? null : cachedFileId(signature);
    if (fileId) return { media: fileId, signature, cached: true };
    const buffer = renderer.renderMapScene(scene);
    if (!buffer) return null;
    return { media: new InputFile(buffer, 'map.jpg'), signature, cached: false };
  }

  /** Запомнить file_id отправленного фото. */
  function remember(signature, message) {
    const sizes = message?.photo;
    const fileId = sizes && sizes.length ? sizes[sizes.length - 1].file_id : null;
    if (!signature || !fileId) return;
    cache.delete(signature);
    cache.set(signature, { fileId, at: Date.now() });
    while (cache.size > MAP_RENDER.photoCacheLimit) cache.delete(cache.keys().next().value);
  }

  function forget(signature) {
    cache.delete(signature);
  }

  return { get, remember, forget, sceneFor, assetsVersion, cacheSize: () => cache.size };
}

module.exports = { createMapPhotoService };
