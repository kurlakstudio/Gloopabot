'use strict';

// Read-модель экрана «🔨 Дела» (GDD §13.8, docs/tech/web-client.md §3.1): что можно собирать и
// делать на клетке, убежище и отдых, надетое, доступные действия. Числа и ключи — без текста
// и кнопок; бот строит из неё текст и инлайн-кнопки, сайт — компоненты.

const world = require('../repositories/world');
const items = require('../repositories/items');
const reserves = require('../repositories/reserves');
const gathering = require('../sim/gathering');
const needs = require('../sim/needs');
const combatSim = require('../sim/combat');
const worldSim = require('../sim/world');
const pvpSim = require('../sim/pvp');
const equipment = require('../sim/equipment');
const hex = require('../sim/hex');
const coords = require('../sim/coords');
const buildingSim = require('../sim/building');
const land = require('../repositories/land');
const houseService = require('../services/houseService');
const jobService = require('../services/jobService');
const bedService = require('../services/bedService');
const roadService = require('../services/roadService');
const { roadCost } = require('../sim/roads');
const { AFK } = require('../constants/afk');
const { GATHERABLES, GATHER_RULES } = require('../constants/gathering');
const { REST } = require('../constants/buildings');
const { OVERLOAD } = require('../constants/recipes');
const { RUINS } = require('../constants/ruins');
const { MONSTERS, COMBAT } = require('../constants/monsters');
const { gearOf } = require('./summaryView');
const { statusOf, resolveSlime, unlockedFor, slimeCore, stoppable } = require('./common');

/** Ходы боя — те же, что кнопки бота (fight-view.js). */
const FIGHT_ACTIONS = Object.freeze(['melee', 'ranged', 'block', 'flee']);

/**
 * Где слайм ночует: действующее убежище (GDD §3.5.1), без него — рабочее место (§3.14.8, work: true);
 * постройка, где оно, стоит ли слайм на его клетке.
 */
async function shelterOf(db, slime, now) {
  const own = await houseService.activeShelter(db, slime.id, now);
  const s = own || await houseService.workBedOf(db, slime.id);
  if (!s) return null;
  const here = Number(s.q) === Number(slime.q) && Number(s.r) === Number(slime.r);
  return { buildingId: s.building_id, kind: s.kind, q: s.q, r: s.r, here, steps: here ? 0 : hex.distance(slime, s), work: !own };
}

/** Отдых после сна в убежище (GDD §3.5.1): +pct % к практике до until, иначе null. */
function restOf(slime, now) {
  if (houseService.restMultiplier(slime, now) <= 1) return null;
  return { pct: Math.round(Number(slime.rest_bonus ?? REST.bonus) * 100), until: new Date(slime.rested_until).toISOString() };
}

/** Должность (GDD §3.14.2) или null. */
function jobOf(job) {
  if (!job) return null;
  return { buildingId: job.building_id, post: job.post, kind: job.kind, q: job.q, r: job.r, dayStartedAt: new Date(job.day_started_at).toISOString(), dayMinutes: Number(job.day_minutes), here: null };
}

/** Запас территории для показа (GDD §3.6.1): примерное число, максимум; boss — кто проснётся, если запас на исходе. */
function reserveOf(resource, amount, max) {
  if (!max) return null;
  return { amount: worldSim.approxReserve(amount), max, boss: worldSim.reserveRunsOut(amount, max) ? worldSim.nextBossName(resource) : null };
}

/**
 * Ресурсы клетки: ключ и навык, сезон и запас территории (🍂 / 🪫 у бота); minutes и chance —
 * настоящие для этого слайма, slow — почему дольше (GDD §3.6.1).
 */
async function resourcesOf(db, cell, slime, now) {
  const keys = gathering.gatherablesAt(cell.terrain, { town: cell.is_town, spoiled: cell.spoiled });
  if (!keys.length) return [];
  const fx = worldSim.effectsAt(now);
  const known = cell.territory_id ? Object.fromEntries((await reserves.listReserves(db, cell.territory_id)).map((r) => [r.resource, r])) : {};
  const equipped = await items.listEquipped(db, slime.id);
  const practice = Object.fromEntries((await items.listSkills(db, slime.id)).map((s) => [s.skill, s.practice]));
  const staminaEnough = statusOf(slime, now).stamina >= GATHER_RULES.heavyStaminaCost;
  const counts = cell.territory_id ? await reserves.terrainCounts(db, cell.territory_id) : null;
  return keys.map((resource) => {
    const max = Number(known[resource]?.max ?? (counts ? worldSim.reserveMax(resource, counts) : 0)) || 0;
    const { skill } = GATHERABLES[resource];
    const plan = gathering.gatherPlan({
      resource, equipped, staminaEnough, practice: practice[skill] || 0, scarce: worldSim.scarcity(known[resource]),
      foodMultiplier: needs.durationMultiplier(slime.food_slots, now), worldMultiplier: fx.gatherMultiplier
    });
    return {
      resource, skill, minutes: Math.max(1, Math.round(plan.minutes)), chance: Math.round(plan.chance * 100), slow: gathering.slowKeys(resource, plan.slow),
      inSeason: fx.inSeason(resource), depleted: Boolean(known[resource]) && known[resource].amount <= 0,
      reserve: reserveOf(resource, known[resource]?.amount ?? max, max)
    };
  });
}

/** Живые рейд-боссы и стражи руин территории (GDD §3.6.1) — для показа; бой — слой боя. */
async function bossesOf(db, cell) {
  if (!cell.territory_id) return [];
  return (await reserves.listAliveBosses(db, cell.territory_id)).map((b) => ({
    id: Number(b.id), bossKey: b.boss_key, resource: b.resource, hp: b.hp, hpMax: b.max_hp, ruins: b.resource === RUINS.resource
  }));
}

/**
 * Стройки на клетке слайма, которым нужно что-то из его сумки (GDD §3.9): list — что и сколько
 * уйдёт, если сдать всё; foreign — чужая, помощь подтверждает игрок (GDD §3.9.2).
 */
async function deliverableSites(db, slime) {
  const sites = (await land.buildingsAt(db, slime.q, slime.r)).filter((b) => b.status === 'site');
  if (!sites.length) return [];
  const have = await items.spendable(db, slime.id);
  const out = [];
  for (const b of sites) {
    const need = buildingSim.remainingNeed(b.kind, b.used, await land.siteStock(db, b.id));
    const list = Object.entries(need).map(([type, n]) => ({ type, n: Math.min(n, have[type] || 0) })).filter((x) => x.n > 0);
    if (!list.length) continue;
    const foreign = Number(b.house_id) !== Number(slime.house_id);
    const { rows: [house] } = foreign ? await db.query('SELECT name FROM houses WHERE id = $1', [b.house_id]) : { rows: [] };
    out.push({
      id: Number(b.id), kind: b.kind, houseId: Number(b.house_id), foreign, houseName: house?.name || null,
      pct: Math.floor(buildingSim.progress(b.kind, b.used || {}) * 100), xy: coords.display(b.q, b.r), list
    });
  }
  return out;
}

/**
 * Текущий бой с монстром (GDD §3.6.1; занятие fight): раунд, здоровье монстра, последний раунд,
 * до какого момента ждёт хода (вручную — COMBAT.manualTurnSeconds, иначе за слайма «Блок»).
 * Исход боя в модели не живёт — его отдаёт действие fight_turn и уведомление в ленте.
 */
function fightOf(slime) {
  const a = slime.activity;
  if (a?.type !== 'fight') return null;
  return {
    monster: a.monster, round: a.round, monsterHp: Math.max(0, a.monster_hp), monsterMax: a.monster_max || MONSTERS[a.monster]?.hp || a.monster_hp,
    boss: a.raid_boss_id ? Number(a.raid_boss_id) : null, afk: Boolean(a.afk), tactic: a.tactic || null,
    last: a.last ? { me: a.last.slimeAction, it: a.last.monsterAction, dealt: a.last.damageToMonster, taken: a.last.damageToSlime, wanted: a.last.wanted || null } : null,
    turnUntil: a.turn_until || null, turnSeconds: COMBAT.manualTurnSeconds,
    tiredRestore: COMBAT.tiredBlockRestore, // блок без сил возвращает ⚡
    staminaCost: { ...COMBAT.staminaCost } // ход дороже остатка ⚡ заменяется блоком (GDD §3.12.2)
  };
}

/**
 * Действия экрана «Дела». Занят (дело, путь) — только «Стоп» (как в боте: кнопок других дел нет);
 * в бою — четыре хода (безопасность слайма: путь новичка их не скрывает). Свободен — сбор каждого
 * ресурса клетки, охота (есть звери; с конца пути), бой с боссом или стражем руин территории
 * (с конца пути) и сон (где заснёт — по убежищу). Сбор и сон открыты с рождения.
 */
function workActions(slime, { resources, shelter, workHere = null, monsters = [], bosses = [], beds = [], sites = [], roads = [] }, unlocked = () => true) {
  const actions = [];
  if (slime.activity?.type === 'fight') return FIGHT_ACTIONS.map((action) => ({ name: 'fight_turn', action }));
  if (stoppable(slime)) actions.push({ name: 'stop' });
  if (slime.activity || slime.state === 'dead') return actions;
  for (const s of sites) actions.push({ name: 'site_deliver', ...s });
  for (const o of roads) if (o.op) actions.push({ name: 'road', op: o.op, dir: o.dir, cost: roadCost(o.op) });
  for (const r of resources) actions.push({ name: 'gather', resource: r.resource, minutes: r.minutes, chance: r.chance, inSeason: r.inSeason, depleted: r.depleted });
  if (monsters.length && unlocked('hunt')) actions.push({ name: 'hunt', monsters });
  for (const b of bosses) actions.push({ name: 'raid', bossId: b.id, bossKey: b.bossKey, ruins: b.ruins });
  // «Идти и спать» (GDD §3.5.8): домой или в ближайшее место у рода; дома — просто «Поспать».
  for (const b of beds) actions.push({ name: 'bed', where: b.where, kind: b.kind, steps: b.steps, time: bedService.hoursText(b.minutes) });
  // На рабочем месте (GDD §3.14.8) — ночлег как в шалаше; workHere — вид постройки под слаймом, где он нанят.
  const home = shelter?.here && !shelter.work;
  const work = !home && Boolean(workHere);
  actions.push({ name: 'sleep', shelter: Boolean(home || work), work, kind: (work ? workHere : shelter?.kind) || null, hasShelter: Boolean(shelter) });
  return actions;
}

/**
 * Модель «Дел» для слайма: данные экрана и действия. unlocked(feature) — путь новичка; бот
 * подставляет can(ctx, f), сайт — путь игрока из базы.
 */
async function workModel(db, slime, { now = new Date(), unlocked = () => true } = {}) {
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  const [job, resources, shelter, gear, load, bosses] = await Promise.all([
    jobService.jobOf(db, slime.id), resourcesOf(db, cell, slime, now), shelterOf(db, slime, now), gearOf(db, slime.id), items.overloadOf(db, slime.id), bossesOf(db, cell)
  ]);
  const monsters = combatSim.monstersAt({ terrain: cell.terrain, isStarterZone: cell.is_starter_zone, regionKey: cell.region_key, town: cell.is_town, pollution: cell.pollution, now });
  const jobView = jobOf(job);
  if (jobView) jobView.here = Number(job.q) === Number(slime.q) && Number(job.r) === Number(slime.r);
  const sick = slime.sick_until && new Date(slime.sick_until) > now ? new Date(slime.sick_until).toISOString() : null;
  const tired = !slime.activity && slime.state !== 'dead' && Number(slime.fatigue) >= AFK.sleepAtFatigue && !(shelter?.here && !shelter.work);
  const beds = tired ? await bedService.bedOptions(db, slime, now) : [];
  const sites = !slime.activity && slime.state !== 'dead' && unlocked('land') ? await deliverableSites(db, slime) : [];
  // Мощёные дороги из клетки (GDD §3.9.10): построить, починить, разрушить.
  const roads = !slime.activity && slime.state !== 'dead' && !cell.is_starter_zone && unlocked('land') ? await roadService.optionsOf(db, slime) : [];
  const shownBosses = unlocked('bosses') ? bosses : [];
  return {
    now: now.toISOString(),
    slime: slimeCore(slime, now),
    cell: { q: cell.q, r: cell.r, terrain: cell.terrain, territoryId: cell.territory_id, starterZone: Boolean(cell.is_starter_zone), town: Boolean(cell.is_town) },
    resources,
    monsters,
    bosses: shownBosses,
    fight: fightOf(slime),
    shelter,
    rest: restOf(slime, now),
    sickUntil: sick,
    gear,
    overload: load.over ? { weight: Math.round(load.weight * 10) / 10, max: load.max, multiplier: OVERLOAD.stepMultiplier } : null,
    fleeSeconds: pvpSim.fleeProtectionLeft(slime.fled_until, now) || 0,
    job: jobView,
    actions: workActions(slime, { resources, shelter, workHere: jobView?.here ? job.kind : null, monsters, bosses: shownBosses, beds, sites, roads }, unlocked)
  };
}

/** Экран «Дела» для игрока: слайм рода по slimeId (чужой или нет — свой). Рода без слаймов — null. */
async function workView(db, { user, house }, slimeId, { now = new Date() } = {}) {
  const { slime } = await resolveSlime(db, { user, house }, slimeId);
  if (!slime) return null;
  return workModel(db, slime, { now, unlocked: unlockedFor(user) });
}

module.exports = { workView, workModel, workActions, fightOf, shelterOf, restOf, gearOf, resourcesOf, FIGHT_ACTIONS };
