'use strict';

// Кусок карты мира для сайта (docs/tech/web-client-v2.md §6; GDD §15.6 — туман войны).
// Клетки в радиусе от центра: базовый ландшафт и территория — всегда; детали (чужие слаймы и
// постройки, монстры, боссы, ресурсы с запасом) — только в поле зрения рода: радиус
// MAP_RENDER.radius от каждого живого слайма рода. Свои постройки и слаймы видны всегда.
// Скрытое туманом сервер не отдаёт; habitat — какие виды водятся на клетке по местности и сезону.

const hex = require('../sim/hex');
const coords = require('../sim/coords');
const worldSim = require('../sim/world');
const combatSim = require('../sim/combat');
const gathering = require('../sim/gathering');
const neighbourhood = require('../repositories/neighbourhood');
const players = require('../repositories/players');
const { withRelations, withBuildingRelations } = require('../repositories/relations');
const { buildingAssets, bossCell } = require('../services/mapScene');
const { shownKind } = require('../sim/building');
const { RUINS } = require('../constants/ruins');
const { MAP_RENDER } = require('../constants/map-render');
const { slimeCore } = require('./common');
const holdingsService = require('../services/holdingsService');
const world = require('../repositories/world');
const items = require('../repositories/items');
const needs = require('../sim/needs');
const { stepDurationMs } = require('../sim/movement');
const { remainingRoute } = require('../services/biomeMap');
const { findPath } = require('../sim/pathfind');
const { roadFactor } = require('../sim/roads');
const roadsRepo = require('../repositories/roads');
const roadService = require('../services/roadService');

/** Наибольший радиус куска: 469 клеток — карта на большом экране с запасом для панорамы. */
const MAX_CHUNK_RADIUS = 12;
/** Радиус поля зрения от слайма (GDD §15.6) — тот же, что окрестность экрана «Карта». */
const VISION_RADIUS = MAP_RENDER.radius;

/** Ключи клеток поля зрения: радиус VISION_RADIUS от каждого живого слайма рода. */
function visionOf(slimes, radius = VISION_RADIUS) {
  const seen = new Set();
  for (const s of slimes) {
    if (s.state === 'dead') continue;
    for (let dq = -radius; dq <= radius; dq++) {
      for (let dr = Math.max(-radius, -dq - radius); dr <= Math.min(radius, -dq + radius); dr++) seen.add(hex.key(s.q + dq, s.r + dr));
    }
  }
  return seen;
}

/**
 * Значки «внимание» над своими постройками (docs/tech/web-client-v2.md §3): запустение, стройка без
 * материалов, заявки на должность, долг работнику, склад полон, выручка на рынке. { [id]: [код] }.
 */
async function buildingAttention(db, houseId, from, now) {
  const o = await holdingsService.overview(db, houseId, from, now);
  const out = {};
  const add = (id, code) => { (out[Number(id)] ||= []).push(code); };
  for (const t of o.territories) {
    for (const b of t.buildings) {
      if (b.status === 'neglected') add(b.id, 'neglected');
      if (b.stalled) add(b.id, 'stalled');
      if (b.job && !b.job.slime_id && Number(b.job.apps) > 0) add(b.id, 'applications');
      if (b.job && Number(b.job.debt) > 0) add(b.id, 'debt');
    }
  }
  for (const st of o.storages) if (st.max && st.types >= st.max) add(st.building.id, 'storage_full');
  const { rows } = await db.query('SELECT market_id FROM market_accounts WHERE house_id = $1 AND amount > 0 GROUP BY market_id', [houseId]);
  for (const r of rows) add(r.market_id, 'revenue');
  return out;
}

/** Значки над своим слаймом: в беде (бой, гибель), без сил, без дела (не в АФК). */
function slimeAttention(s) {
  if (s.state === 'dead') return ['dead'];
  if (s.activity?.type === 'fight' || s.activity?.type === 'pvp') return ['fight'];
  if (needs.isExhausted(s.fatigue)) return ['exhausted'];
  if (!s.activity && !s.afk) return ['idle'];
  return [];
}

/** Запас ресурса территории: level — как на картинке окрестности (plenty | medium | low | out_of_season | null), amount ≈ и max. */
function reserveInfo(res, info, fx) {
  if (!info) return { level: null };
  if (!fx.inSeason(res)) return { level: 'out_of_season' };
  const max = worldSim.reserveMax(res, info.counts || {});
  if (!max) return { level: null };
  const known = (info.reserves || []).find((x) => x.resource === res) || { amount: max, max };
  return { level: worldSim.reserveLevel(known.amount, known.max), amount: worldSim.approxReserve(known.amount), max: Number(known.max) };
}

/**
 * Кусок карты для игрока: центр (q, r), радиус ≤ MAX_CHUNK_RADIUS.
 * @returns {{ now, center, radius, vision, cells, territories, buildings, slimes, bosses, self }}
 */
async function worldChunk(db, { user, house }, { q, r, radius, slimeId = null, now = new Date() }) {
  const rad = Math.max(1, Math.min(MAX_CHUNK_RADIUS, Number(radius) || MAX_CHUNK_RADIUS));
  const center = { q: Number(q), r: Number(r) };
  const mine = await players.listSlimesOfHouse(db, house.id);
  const seen = visionOf(mine);
  const fx = worldSim.effectsAt(now);
  // Запас клетки — по поясу шире на радиус зрения: хватает для всех видимых клеток куска.
  const [cells, buildings, slimes] = await Promise.all([
    neighbourhood.listCellsAround(db, center.q, center.r, rad),
    neighbourhood.listBuildingsAround(db, center.q, center.r, rad),
    neighbourhood.listSlimesAround(db, center.q, center.r, rad)
  ]);
  const isSeen = (c) => seen.has(hex.key(c.q, c.r));
  // Дороги (GDD §3.9.10): свои — всегда, чужие — если виден хотя бы один конец.
  const roads = (await roadService.forMap(db, center, rad))
    .filter((x) => x.house_id === house.id || isSeen(x.a) || isSeen(x.b))
    .map(({ a, b, broken, building }) => ({ a, b, broken, building }));
  const seenCells = cells.filter(isSeen);
  const info = await neighbourhood.territoriesInfo(db, seenCells.map((c) => c.territory_id));

  const territories = {};
  const outCells = cells.map((c) => {
    if (c.territory_id != null && !territories[c.territory_id]) {
      territories[c.territory_id] = { ru: c.territory_ru, en: c.territory_en, starter: Boolean(c.is_starter_zone) };
    }
    const flooded = fx.flooded.includes(c.terrain);
    const cell = { q: c.q, r: c.r, xy: coords.display(c.q, c.r), terrain: c.terrain, flooded, territoryId: c.territory_id ?? null, seen: isSeen(c) };
    if (!cell.seen) {
      // Ареал — знание справочника (GDD §15.6). Город не учитываем: он выдал бы чужую ратушу в тумане.
      cell.habitat = combatSim.monstersAt({ terrain: c.terrain, isStarterZone: c.is_starter_zone, regionKey: c.region_key, now });
      return cell;
    }
    const town = Boolean(c.is_town);
    cell.town = town;
    cell.resources = gathering.gatherablesAt(c.terrain, { town, spoiled: c.spoiled }).map((key) => ({ key, ...reserveInfo(key, info[c.territory_id], fx) }));
    cell.monsters = combatSim.monstersAt({ terrain: c.terrain, isStarterZone: c.is_starter_zone, regionKey: c.region_key, town, pollution: c.pollution, now });
    return cell;
  });

  const attention = await buildingAttention(db, house.id, center, now);
  const outBuildings = (await withBuildingRelations(db, house.id, buildings.filter((b) => !b.upgrade_of && (b.house_id === house.id || isSeen(b)))))
    .map((b) => ({
      id: Number(b.id), q: b.q, r: b.r, kind: b.kind, look: shownKind(b), status: b.status, own: b.house_id === house.id, relation: b.relation,
      level: b.kind === 'town_hall' ? Number(b.state?.level) || 1 : null, asset: buildingAssets(b),
      attention: b.house_id === house.id ? attention[Number(b.id)] || [] : []
    }))
    .filter((b) => b.asset);

  const mineIds = new Set(mine.map((s) => s.id));
  const foreign = await withRelations(db, house.id, slimes.filter((s) => !mineIds.has(s.id) && isSeen(s)));
  const names = foreign.length
    ? Object.fromEntries((await db.query(
      `SELECT s.id, s.name, s.emoji, h.name AS house_name FROM slimes s JOIN houses h ON h.id = s.house_id WHERE s.id = ANY($1::bigint[])`,
      [foreign.map((s) => s.id)]
    )).rows.map((x) => [Number(x.id), x]))
    : {};
  const inChunk = (s) => hex.distance(center, s) <= rad;
  const outSlimes = [
    ...mine.filter(inChunk).map((s) => ({
      id: s.id, q: s.q, r: s.r, name: s.name, emoji: s.emoji || null, relation: 'own', temperament: s.temperament || null, own: true, selected: s.id === Number(slimeId ?? user.selected_slime_id),
      houseName: house.name || null, outlaw: false, state: s.state, activityType: s.activity?.type || null, afk: Boolean(s.afk),
      attention: slimeAttention(s), route: remainingRoute(s.activity)
    })),
    ...foreign.map((s) => ({
      id: Number(s.id), q: s.q, r: s.r, name: names[s.id]?.name ?? '?', emoji: names[s.id]?.emoji || null, relation: s.relation, temperament: null, own: false, selected: false,
      houseName: names[s.id]?.house_name || null, outlaw: Boolean(s.outlaw), state: null, activityType: null, afk: false,
      attention: [], route: []
    }))
  ];

  // Боссы — на своей клетке территории (как на картинке окрестности), только в поле зрения.
  const bosses = [];
  for (const [tid, t] of Object.entries(info)) {
    const tCells = cells.filter((c) => String(c.territory_id) === tid);
    const ruins = outBuildings.filter((b) => b.status === 'abandoned' && String(cells.find((c) => c.q === b.q && c.r === b.r)?.territory_id) === tid);
    for (const b of t.bosses || []) {
      const at = bossCell(b, tCells, ruins);
      if (!at || !isSeen(at)) continue;
      bosses.push({ id: Number(b.id), q: at.q, r: at.r, key: b.boss_key, hp: b.hp, hpMax: b.max_hp, ruins: b.resource === RUINS.resource });
    }
  }

  const self = mine.find((s) => s.id === Number(slimeId)) || mine.find((s) => s.id === user.selected_slime_id) || mine[0] || null;
  return {
    now: now.toISOString(),
    center, radius: rad, visionRadius: VISION_RADIUS,
    self: self ? slimeCore(self, now) : null,
    season: worldSim.seasonAt(now).key,
    cells: outCells,
    territories,
    roads,
    buildings: outBuildings,
    slimes: outSlimes,
    bosses
  };
}

/**
 * Путь слайма до клетки до того, как он пошёл (клик по карте): шаги, время по таймерам и клетки —
 * тем же поиском, что движение (сезон, перегруз, обувь). null — пути нет.
 */
async function pathPreview(db, slime, to, now = new Date()) {
  const fx = worldSim.effectsAt(now);
  const terrainAt = worldSim.seasonalTerrain(await world.loadTerrainMap(db), fx.flooded);
  const slow = (await items.stepFactorOf(db, slime.id)).factor;
  const from = { q: slime.q, r: slime.r };
  if (from.q === to.q && from.r === to.r) return { steps: 0, ms: 0, path: [] };
  const roads = await roadsRepo.activeRoads(db);
  const route = findPath(from, to, terrainAt, { roads });
  if (!route || !route.path.length) return null;
  const ms = route.path.reduce((sum, c, i) => sum + stepDurationMs(terrainAt(c.q, c.r), fx.stepMultiplier * slow * roadFactor(roads, i ? route.path[i - 1] : from, c)), 0);
  return { steps: route.path.length, ms, path: route.path.map((c) => ({ q: c.q, r: c.r })) };
}

module.exports = { worldChunk, visionOf, pathPreview, slimeAttention, buildingAttention, MAX_CHUNK_RADIUS, VISION_RADIUS };
