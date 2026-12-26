'use strict';

// Мощёные дороги (GDD §3.9.10): что можно сделать с дорогой из клетки слайма, итог занятия и
// недельное содержание. Функции работают в транзакции вызывающего.

const hex = require('../sim/hex');
const { isPassable } = require('../sim/terrain');
const { edgeOf, edgeKey } = require('../sim/roads');
const { ROADS } = require('../constants/roads');
const roads = require('../repositories/roads');
const realmService = require('./realmService');
const knowledge = require('./knowledgeService');

/** Правитель страны рода с запоминанием на время одного вызова. */
function rulers(db) {
  const known = new Map();
  return async (houseId) => {
    const id = Number(houseId);
    if (!known.has(id)) known.set(id, Number(await knowledge.rulerOf(db, id)));
    return known.get(id);
  };
}

/** Чья земля для рода: own — своей страны, ally — союзного рода, foreign — чужая, none — ничья. */
async function landSide(db, rulerOf, houseId, ownerId) {
  if (!ownerId) return 'none';
  if (await rulerOf(ownerId) === await rulerOf(houseId)) return 'own';
  return (await realmService.allianceOf(db, houseId, ownerId)) ? 'ally' : 'foreign';
}

/** Клетка слайма, соседи и дороги к ним. */
async function around(db, slime) {
  const rulerOf = rulers(db);
  const cells = new Map((await roads.cellsWithOwners(db, slime)).map((c) => [hex.key(c.q, c.r), c]));
  const byEdge = new Map((await roads.listAround(db, slime.q, slime.r, 0)).map((x) => [edgeKey({ q: x.aq, r: x.ar }, { q: x.bq, r: x.br }), x]));
  const sides = new Map();
  const side = async (cell) => {
    const owner = cell?.owner_house_id || null;
    if (!sides.has(owner)) sides.set(owner, await landSide(db, rulerOf, slime.house_id, owner));
    return sides.get(owner);
  };
  return { rulerOf, side, here: cells.get(hex.key(slime.q, slime.r)) || null, cells, byEdge };
}

/** Почему занятие op с дорогой в сторону dir нельзя; null — можно. Коды — activity.error_*. */
async function refusal(db, slime, dir, op, ctx) {
  const to = hex.neighbor(slime.q, slime.r, dir);
  const road = ctx.byEdge.get(edgeKey(slime, to)) || null;
  const there = ctx.cells.get(hex.key(to.q, to.r)) || null;
  if (op === 'build') {
    if (road) return 'road_exists';
    if (!there || !isPassable(there.terrain) || !ctx.here || !isPassable(ctx.here.terrain)) return 'road_terrain';
    return (await ctx.side(ctx.here)) === 'own' && (await ctx.side(there)) === 'own' ? null : 'road_not_own_land';
  }
  if (!road) return 'no_road';
  if (op === 'repair') return road.status === 'broken' ? null : 'road_intact';
  // Ломать — только на чужой земле; союзникам нельзя; слайм страны-хозяйки на клетке не даёт.
  if (road.status !== 'active') return 'no_road';
  const side = await ctx.side(ctx.here);
  if (side === 'own') return 'road_own';
  if (side === 'ally') return 'road_ally';
  if (side === 'foreign') {
    const owner = await ctx.rulerOf(ctx.here.owner_house_id);
    for (const h of await roads.housesAt(db, slime)) if (await ctx.rulerOf(h) === owner) return 'road_defended';
  }
  return null;
}

/** Можно ли занятие op в сторону dir. @returns {string|null} код отказа */
async function check(db, slime, dir, op) {
  return refusal(db, slime, dir, op, await around(db, slime));
}

/**
 * Шесть сторон клетки слайма: дорога и что с ней можно сделать.
 * @returns {Promise<{dir, q, r, terrain: string|null, passable: boolean, status: 'active'|'broken'|null, op: string|null, reason: string|null}[]>}
 */
async function optionsOf(db, slime) {
  const ctx = await around(db, slime);
  const out = [];
  for (const dir of hex.DIRECTION_KEYS) {
    const to = hex.neighbor(slime.q, slime.r, dir);
    const status = ctx.byEdge.get(edgeKey(slime, to))?.status || null;
    const terrain = ctx.cells.get(hex.key(to.q, to.r))?.terrain || null;
    const op = !status ? 'build' : status === 'broken' ? 'repair' : 'break';
    const reason = await refusal(db, slime, dir, op, ctx);
    out.push({ dir, ...to, terrain, passable: Boolean(terrain) && isPassable(terrain), status, op: reason ? null : op, reason });
  }
  return out;
}

/** Кому сообщать о дороге: роду, который её содержит, и хозяину земли, где стоит слайм. */
async function interested(db, slime, road) {
  const here = (await roads.cellsWithOwners(db, slime)).find((c) => c.q === slime.q && c.r === slime.r);
  return [...new Set([road.house_id, here?.owner_house_id].filter(Boolean).map(Number))].filter((h) => h !== Number(slime.house_id));
}

/**
 * Занятие закончено: построить, починить или разрушить. Пока слайм работал, всё могло измениться
 * (дорогу уже построили, земля сменила хозяина) — тогда ничего не сделано.
 * @returns {{ ok: boolean, reason: string|null, road: object|null }}
 */
async function complete(db, slime, { op, dir }) {
  const to = hex.neighbor(slime.q, slime.r, dir);
  let road = await roads.getRoad(db, slime, to, { forUpdate: true });
  const reason = await check(db, slime, dir, op);
  if (reason) return { ok: false, reason, road };
  if (op === 'build') {
    road = await roads.createRoad(db, slime, to, slime.house_id);
    return road ? { ok: true, reason: null, road } : { ok: false, reason: 'road_exists', road: null };
  }
  await roads.setStatus(db, road.id, op === 'repair' ? 'active' : 'broken');
  return { ok: true, reason: null, road };
}

/**
 * Недельное содержание дорог: платит построивший род, пока дорога на земле его страны; иначе дорога
 * переходит хозяину земли. Не хватило на складах или земля ничья — дорога разрушена (чинится).
 * @returns {{ paid: number, broken: number }}
 */
async function collectUpkeep(db) {
  const { takeFromStorages } = require('./houseService');
  const rulerOf = rulers(db);
  const out = { paid: 0, broken: 0 };
  const failed = new Map();
  for (const road of await roads.listForUpkeep(db)) {
    const owners = [road.a_owner, road.b_owner].filter(Boolean);
    const mine = await rulerOf(road.house_id);
    let payer = null;
    for (const o of owners) if (await rulerOf(o) === mine) payer = road.house_id;
    payer = payer || owners[0] || null;
    if (payer && Number(payer) !== Number(road.house_id)) await roads.setHouse(db, road.id, payer);
    if (payer && await takeFromStorages(db, payer, road.a_territory_id, ROADS.upkeep)) { out.paid++; continue; }
    await roads.setStatus(db, road.id, 'broken');
    out.broken++;
    const house = payer || road.house_id;
    failed.set(house, (failed.get(house) || 0) + 1);
  }
  for (const [houseId, n] of failed) await realmService.notifyHouse(db, houseId, 'road.upkeep_failed', { n });
  return out;
}

/**
 * Дороги для карты вокруг клетки: готовые, разрушенные и строящиеся (GDD §3.9.10). Строящейся нет
 * в таблице roads — её ребро берётся из занятия слайма; радиус +1: мостить могут из-за края карты.
 * @returns {{ a: {q,r}, b: {q,r}, broken: boolean, building: boolean, house_id: number }[]}
 */
async function forMap(db, { q, r }, radius) {
  const out = (await roads.listAround(db, q, r, radius)).map((x) => ({
    a: { q: x.aq, r: x.ar }, b: { q: x.bq, r: x.br }, broken: x.status === 'broken', building: false, house_id: x.house_id
  }));
  const known = new Map(out.map((x) => [edgeKey(x.a, x.b), x]));
  for (const s of await roads.listBuildersAround(db, q, r, radius + 1)) {
    if (!hex.DIRECTIONS[s.dir]) continue;
    const e = edgeOf(s, hex.neighbor(s.q, s.r, s.dir));
    const site = { a: { q: e.aq, r: e.ar }, b: { q: e.bq, r: e.br }, broken: false, building: true, house_id: s.house_id };
    if (Math.min(hex.distance({ q, r }, site.a), hex.distance({ q, r }, site.b)) > radius) continue;
    // Одно ребро могут мостить двое — на карте оно одно.
    const key = edgeKey(site.a, site.b);
    if (known.has(key)) continue;
    known.set(key, site);
    out.push(site);
  }
  return out;
}

module.exports = { forMap, check, optionsOf, interested, complete, collectUpkeep };
