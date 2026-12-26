'use strict';

// Режим для незрячих (GDD §8.4): окрестность слайма текстом вместо картинки. Каждый эмодзи —
// рядом со словом; направления словами; клетка слайма, 6 соседей по часовой стрелке, второе кольцо
// коротко по направлениям, сезон и погода. Функции принимают t (ключ → строка) и язык, а не ctx:
// описание нужно и экрану карты, и сообщению «дошёл» из воркера.

const { shownKind } = require('../sim/building');
const coords = require('../sim/coords');
const neighbourhood = require('../repositories/neighbourhood');
const { withRelations, withBuildingRelations } = require('../repositories/relations');
const { DOTS } = require('../sim/relation');
const worldRepo = require('../repositories/world');
const hex = require('../sim/hex');
const worldSim = require('../sim/world');
const combatSim = require('../sim/combat');
const gathering = require('../sim/gathering');
const { isPassable } = require('../sim/terrain');
const { stepDurationMs } = require('../sim/movement');
const { roadFactor } = require('../sim/roads');
const roadsRepo = require('../repositories/roads');
const { GAME } = require('../constants/world');
const items = require('../repositories/items');

const CLOCKWISE = ['ne', 'e', 'se', 'sw', 'w', 'nw'];

const pick = (lang, ru, en) => (lang === 'en' ? (en || ru) : (ru || en));

function msText(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/** Направление от центра к клетке второго кольца: ближайшее из 6 по углу. */
function sectorOf(center, cell) {
  const toXY = (c) => ({ x: Math.sqrt(3) * (c.q + c.r / 2), y: 1.5 * c.r });
  const a = toXY(center);
  const b = toXY(cell);
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  let best = null;
  let bestDiff = Infinity;
  for (const dir of CLOCKWISE) {
    const n = toXY(hex.neighbor(center.q, center.r, dir));
    const d = Math.atan2(n.y - a.y, n.x - a.x);
    let diff = Math.abs(ang - d);
    if (diff > Math.PI) diff = 2 * Math.PI - diff;
    if (diff < bestDiff) { bestDiff = diff; best = dir; }
  }
  return best;
}

/**
 * Данные окрестности для описания.
 * @returns {{ cells, buildings, slimes, info }}
 */
async function loadAround(db, slime, radius = 2) {
  const cells = await neighbourhood.listCellsAround(db, slime.q, slime.r, radius);
  const buildings = await withBuildingRelations(db, slime.house_id, await neighbourhood.listBuildingsAround(db, slime.q, slime.r, radius));
  const slimes = await withRelations(db, slime.house_id, (await neighbourhood.listSlimesAround(db, slime.q, slime.r, radius)).filter((s) => s.id !== slime.id));
  const info = await neighbourhood.territoriesInfo(db, cells.map((c) => c.territory_id));
  return { cells, buildings, slimes, info };
}

/** «Ягоды — мало, ≈40 из 120»; кончился или не сезон — без числа (GDD §3.6.1). */
function reserveText(t, resource, r, inSeason = true) {
  const level = inSeason ? worldSim.reserveLevel(r.amount, r.max) : 'out_of_season';
  const params = { resource: t(`item.${resource}`), level: t(`world.level_${level}`), n: worldSim.approxReserve(r.amount), max: r.max };
  return t(level === 'depleted' || level === 'out_of_season' ? 'world.reserve_item' : 'world.reserve_item_n', params);
}

/** «⚠️ Ягоды на исходе (≈8 из 120): кончатся — проснётся Терновый великан». */
function reserveLow(t, resource, r) {
  return t('world.reserve_low', { resource: t(`item.${resource}`), n: worldSim.approxReserve(r.amount), max: r.max, boss: t(`monster.${worldSim.nextBossName(resource)}`) });
}

/** Ресурсы клетки словами с уровнем запаса территории. */
function resourcesText(t, cell, info, now) {
  const fx = worldSim.effectsAt(now);
  const tInfo = info[cell.territory_id];
  const parts = [];
  for (const res of gathering.gatherablesAt(cell.terrain, { town: cell.is_town, spoiled: cell.spoiled })) {
    if (!fx.inSeason(res)) { parts.push(`${t(`item.${res}`)} — ${t('world.level_out_of_season')}`); continue; }
    const max = tInfo ? worldSim.reserveMax(res, tInfo.counts) : 0;
    const r = tInfo?.reserves.find((x) => x.resource === res) || { amount: max, max };
    parts.push(max ? reserveText(t, res, r) : t(`item.${res}`));
  }
  return parts;
}

function monstersText(t, cell, info, now) {
  const pool = combatSim.monstersAt({ terrain: cell.terrain, isStarterZone: cell.is_starter_zone, regionKey: cell.region_key, town: cell.is_town, pollution: cell.pollution, now });
  if (!pool.length) return [];
  const tInfo = info[cell.territory_id];
  const game = tInfo?.reserves.find((x) => x.resource === GAME.resource);
  const gameMax = tInfo ? worldSim.reserveMax(GAME.resource, tInfo.counts) : 0;
  const level = game ? worldSim.reserveLevel(game.amount, game.max) : 'plenty';
  const names = pool.map((m) => t(`monster.${m}`)).join(', ');
  return [gameMax ? `${t('a11y.monsters')}: ${names} (${t('item.game')} — ${t(`world.level_${level}`)})` : `${t('a11y.monsters')}: ${names}`];
}

function thingsAt(t, q, r, data, self) {
  const out = [];
  for (const b of data.buildings.filter((x) => x.q === q && x.r === r && !x.upgrade_of)) {
    const whose = b.house_id === self.house_id ? t('a11y.ours') : `${b.relation ? `${DOTS[b.relation]} ` : ''}${t(['ally', 'enemy'].includes(b.relation) ? `a11y.building_${b.relation}` : 'a11y.theirs')}`;
    const state = b.status === 'site' ? t('a11y.site') : b.status === 'abandoned' ? t('a11y.abandoned') : '';
    out.push(`🏠 ${t(`building.${shownKind(b)}`)}${state ? ` (${state})` : ''}, ${whose}`);
  }
  const here = data.slimes.filter((s) => s.q === q && s.r === r);
  const outlaws = here.filter((s) => s.outlaw).length;
  for (const rel of ['own', 'ally', 'stranger', 'enemy']) {
    const n = here.filter((s) => s.relation === rel).length;
    if (n) out.push(`${DOTS[rel]} ${t(`a11y.slimes_${rel}`, { n })}`);
  }
  if (outlaws) out.push(`☠️ ${t('a11y.outlaws', { n: outlaws })}`);
  return out;
}

function territoryName(lang, cell) {
  return pick(lang, cell.territory_ru, cell.territory_en) || '—';
}

/**
 * Описание окрестности строками (HTML-безопасный текст: имена территорий — из БД без тегов).
 * @param {{ t, lang, now?, escape? }} opts
 */
async function describeNeighbourhood(db, slime, { t, lang, now = new Date(), escape = (s) => s }) {
  const data = await loadAround(db, slime);
  const slow = (await items.stepFactorOf(db, slime.id)).factor; // перегруз и обувь (GDD §3.13)
  const at = (q, r) => data.cells.find((c) => c.q === q && c.r === r) || null;
  const center = at(slime.q, slime.r);
  const fx = worldSim.effectsAt(now);
  const terrainAt = worldSim.seasonalTerrain(await worldRepo.loadTerrainMap(db), fx.flooded);
  const roads = await roadsRepo.activeRoadsAt(db, slime);
  const lines = [t('a11y.title')];
  if (center) {
    lines.push(t('a11y.here', {
      territory: escape(territoryName(lang, center)), terrain: t(`terrain.${center.terrain}`), ...coords.params(center)
    }));
    if (center.is_starter_zone) lines.push(`🛡 ${t('a11y.safe')}`);
    const res = resourcesText(t, center, data.info, now);
    if (res.length) lines.push(`🌿 ${t('a11y.resources')}: ${res.join('; ')}`);
    lines.push(...monstersText(t, center, data.info, now).map((x) => `🐾 ${x}`));
    lines.push(...thingsAt(t, center.q, center.r, data, slime));
  }

  lines.push('', t('a11y.ring1'));
  for (const dir of CLOCKWISE) {
    const n = hex.neighbor(slime.q, slime.r, dir);
    const c = at(n.q, n.r);
    const head = `${t(`a11y.dir_${dir}`)}`;
    if (!c) { lines.push(`${head}: ${t('a11y.edge')}`); continue; }
    if (!isPassable(c.terrain)) { lines.push(`${head}: 🚫 ${t(`terrain.${c.terrain}`)} — ${t('a11y.impassable')}`); continue; }
    const parts = [t(`terrain.${c.terrain}`)];
    if (center && c.territory_id !== center.territory_id) parts.push(t('a11y.territory', { territory: escape(territoryName(lang, c)) }));
    const res = resourcesText(t, c, data.info, now);
    if (res.length) parts.push(res.join(', '));
    parts.push(...monstersText(t, c, data.info, now));
    parts.push(...thingsAt(t, c.q, c.r, data, slime));
    const flooded = terrainAt(c.q, c.r) !== c.terrain;
    const road = roadFactor(roads, slime, c);
    if (road !== 1) parts.push(t('a11y.road'));
    parts.push(t(flooded ? 'a11y.step_flooded' : 'a11y.step', { time: msText(stepDurationMs(terrainAt(c.q, c.r), fx.stepMultiplier * slow * road)) }));
    lines.push(`${head}: ${parts.join('; ')}`);
  }

  // Второе кольцо — коротко, по направлениям; без пустых.
  const far = {};
  for (const c of data.cells.filter((x) => hex.distance(slime, x) === 2)) {
    const dir = sectorOf(slime, c);
    const parts = (far[dir] ||= new Set());
    parts.add(isPassable(c.terrain) ? t(`terrain.${c.terrain}`) : `🚫 ${t(`terrain.${c.terrain}`)}`);
    if (center && c.territory_id && c.territory_id !== center.territory_id) parts.add(t('a11y.territory', { territory: escape(territoryName(lang, c)) }));
    for (const x of thingsAt(t, c.q, c.r, data, slime)) parts.add(x);
  }
  const farLines = CLOCKWISE.filter((d) => far[d]?.size).map((d) => `${t(`a11y.far_${d}`)}: ${[...far[d]].join(', ')}`);
  if (farLines.length) lines.push('', t('a11y.ring2'), ...farLines);

  const s = worldSim.seasonAt(now);
  const day = Math.floor((now - s.startsAt) / worldSim.DAY) + 1;
  lines.push('', t('world.season_line', { season: t(`season.${s.key}`), day, weather: t(`weather.${worldSim.weatherAt(now).key}`) }));
  return lines;
}

/** Направление словом и число шагов до клетки (для карты биома). */
function bearing(t, from, to) {
  const steps = hex.distance(from, to);
  if (!steps) return t('a11y.right_here');
  const dir = steps === 1 ? hex.directionTo(from, to) : sectorOf(from, to);
  return t('a11y.bearing', { dir: t(`a11y.dirw_${dir}`), n: steps });
}

module.exports = { describeNeighbourhood, reserveText, reserveLow, bearing, sectorOf, CLOCKWISE };
