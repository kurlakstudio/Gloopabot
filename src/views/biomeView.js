'use strict';

// Read-модель карты биома (GDD §15.5, §13.8): название биома и адрес слайма, маршрут «Идти к…»,
// род на карте, страны, маршруты АФК рода — то, что бот пишет в подписи к фото. Картинка —
// GET /api/map/biome/image тем же сервисом, что у бота. Гостю — только биом и страны.

const { remainingSteps } = require('../sim/movement');
const world = require('../repositories/world');
const { resolveSlime, slimeCore } = require('./common');

/** Название биома на обоих языках — данные мира, не локаль. */
async function biomeNames(db, biome) {
  return biome ? { ru: await biome.biomeName(db, 'ru'), en: await biome.biomeName(db, 'en') } : { ru: '', en: '' };
}

/** Карта биома для игрока. biome — createBiomeMapService; lang — язык названий стран. */
async function biomeView(db, { user, house }, slimeId, { biome, lang = 'ru', now = new Date() } = {}) {
  const { slime } = await resolveSlime(db, { user, house }, slimeId);
  if (!slime) return null;
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  const out = {
    now: now.toISOString(),
    slime: slimeCore(slime, now),
    biome: await biomeNames(db, biome),
    where: { region: { ru: cell?.region_ru, en: cell?.region_en }, district: { ru: cell?.district_ru, en: cell?.district_en }, territory: { ru: cell?.territory_ru, en: cell?.territory_en } },
    route: null, house: { slimes: 0, buildings: 0, sites: 0 }, realms: [], titles: [], otherTitles: [], afkRoutes: []
  };
  const act = slime.activity;
  if (act?.type === 'move' && act.target && !act.dir) {
    const target = await world.getCellInfo(db, act.target.q, act.target.r);
    out.route = { q: act.target.q, r: act.target.r, territory: { ru: target?.territory_ru, en: target?.territory_en }, steps: remainingSteps(act) };
  }
  if (biome) {
    out.house = (await biome.houseMarks(db, slime)).counts;
    out.realms = (await biome.realms(db, slime, lang)).map((r) => ({ rulerId: r.rulerId, name: r.name, house: r.house ?? null, own: Boolean(r.own), color: r.color.hex, cells: r.cells.length }));
    out.titles = (await biome.titleLands(db, slime, lang)).map((x) => ({ kind: x.kind, name: x.name, held: x.held, total: x.total }));
    out.otherTitles = (await biome.otherTitles(db, slime, lang)).map((x) => ({ kind: x.kind, title: x.title, house: x.house }));
    out.afkRoutes = (await biome.afkRoutes(db, slime)).map((a) => ({ slimeId: a.slimeId, name: a.name, color: a.color, loop: a.loop, stops: a.stops.length }));
  }
  return out;
}

/** Карта биома для гостя: название и страны (все — чужие). */
async function guestBiomeView(db, { biome, lang = 'ru' } = {}) {
  if (!biome) return { biome: { ru: '', en: '' }, realms: [] };
  const realms = await biome.realms(db, { house_id: null, q: 0, r: 0 }, lang);
  return {
    biome: await biomeNames(db, biome),
    realms: realms.map((r) => ({ rulerId: r.rulerId, name: r.name, house: r.house ?? null, own: false, color: r.color.hex, cells: r.cells.length }))
  };
}

module.exports = { biomeView, guestBiomeView };
