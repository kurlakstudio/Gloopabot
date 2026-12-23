'use strict';

// Read-модель экрана «🔨 Дела» (GDD §13.8, docs/tech/web-client.md §3.1): что можно собирать и
// делать на клетке, убежище и отдых, надетое, доступные действия. Числа и ключи — без текста
// и кнопок; бот строит из неё текст и инлайн-кнопки, сайт — компоненты.

const world = require('../repositories/world');
const items = require('../repositories/items');
const reserves = require('../repositories/reserves');
const gathering = require('../sim/gathering');
const combatSim = require('../sim/combat');
const worldSim = require('../sim/world');
const pvpSim = require('../sim/pvp');
const equipment = require('../sim/equipment');
const hex = require('../sim/hex');
const houseService = require('../services/houseService');
const jobService = require('../services/jobService');
const bedService = require('../services/bedService');
const { AFK } = require('../constants/afk');
const { GATHERABLES } = require('../constants/gathering');
const { REST } = require('../constants/buildings');
const { OVERLOAD } = require('../constants/recipes');
const { RUINS } = require('../constants/ruins');
const { MONSTERS, COMBAT } = require('../constants/monsters');
const { resolveSlime, unlockedFor, slimeCore, stoppable } = require('./common');

/** Ходы боя — те же, что кнопки бота (fight-view.js). */
const FIGHT_ACTIONS = Object.freeze(['melee', 'ranged', 'block', 'flee']);

/** Действующее убежище слайма (GDD §3.5.1): постройка, где оно, стоит ли слайм на его клетке. */
async function shelterOf(db, slime, now) {
  const s = await houseService.shelterOf(db, slime.id);
  if (!s || s.status !== 'active' || (s.paid_until && new Date(s.paid_until) <= now)) return null;
  const here = Number(s.q) === Number(slime.q) && Number(s.r) === Number(slime.r);
  return { buildingId: s.building_id, kind: s.kind, q: s.q, r: s.r, here, steps: here ? 0 : hex.distance(slime, s) };
}

/** Отдых после сна в убежище (GDD §3.5.1): +pct % к практике до until, иначе null. */
function restOf(slime, now) {
  if (houseService.restMultiplier(slime, now) <= 1) return null;
  return { pct: Math.round(Number(slime.rest_bonus ?? REST.bonus) * 100), until: new Date(slime.rested_until).toISOString() };
}

/** Надетое с прочностью: [{ id, typeKey, slot, durability, durMax }]. */
async function gearOf(db, slimeId) {
  return (await items.listEquipped(db, slimeId)).map((it) => ({
    id: it.id, typeKey: it.type_key, slot: it.equipped_slot,
    durability: it.durability == null ? null : Math.round(Number(it.durability)), durMax: it.durability == null ? null : equipment.maxDurability(it)
  }));
}

/** Должность (GDD §3.14.2) или null. */
function jobOf(job) {
  if (!job) return null;
  return { buildingId: job.building_id, post: job.post, kind: job.kind, q: job.q, r: job.r, dayStartedAt: new Date(job.day_started_at).toISOString(), dayMinutes: Number(job.day_minutes), here: null };
}

/**
 * Ресурсы клетки: ключ, минуты и навык из констант, сезон и запас территории (🍂 / 🪫 у бота).
 */
async function resourcesOf(db, cell, now) {
  const keys = gathering.gatherablesAt(cell.terrain, { town: cell.is_town });
  if (!keys.length) return [];
  const fx = worldSim.effectsAt(now);
  const known = cell.territory_id ? Object.fromEntries((await reserves.listReserves(db, cell.territory_id)).map((r) => [r.resource, r])) : {};
  return keys.map((resource) => ({
    resource, minutes: GATHERABLES[resource].minutes, skill: GATHERABLES[resource].skill,
    inSeason: fx.inSeason(resource), depleted: Boolean(known[resource]) && known[resource].amount <= 0
  }));
}

/** Живые рейд-боссы и стражи руин территории (GDD §3.6.1) — для показа; бой — слой боя. */
async function bossesOf(db, cell) {
  if (!cell.territory_id) return [];
  return (await reserves.listAliveBosses(db, cell.territory_id)).map((b) => ({
    id: Number(b.id), bossKey: b.boss_key, resource: b.resource, hp: b.hp, hpMax: b.max_hp, ruins: b.resource === RUINS.resource
  }));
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
    staminaCost: { ...COMBAT.staminaCost } // ход дороже остатка ⚡ заменяется блоком (GDD §3.12.2)
  };
}

/**
 * Действия экрана «Дела». Занят (дело, путь) — только «Стоп» (как в боте: кнопок других дел нет);
 * в бою — четыре хода (безопасность слайма: путь новичка их не скрывает). Свободен — сбор каждого
 * ресурса клетки, охота (есть звери; с конца пути), бой с боссом или стражем руин территории
 * (с конца пути) и сон (где заснёт — по убежищу). Сбор и сон открыты с рождения.
 */
function workActions(slime, { resources, shelter, monsters = [], bosses = [], beds = [] }, unlocked = () => true) {
  const actions = [];
  if (slime.activity?.type === 'fight') return FIGHT_ACTIONS.map((action) => ({ name: 'fight_turn', action }));
  if (stoppable(slime)) actions.push({ name: 'stop' });
  if (slime.activity || slime.state === 'dead') return actions;
  for (const r of resources) actions.push({ name: 'gather', resource: r.resource, minutes: r.minutes, inSeason: r.inSeason, depleted: r.depleted });
  if (monsters.length && unlocked('hunt')) actions.push({ name: 'hunt', monsters });
  for (const b of bosses) actions.push({ name: 'raid', bossId: b.id, bossKey: b.bossKey, ruins: b.ruins });
  // «Идти и спать» (GDD §3.5.8): домой или в ближайшее место у рода; дома — просто «Поспать».
  for (const b of beds) actions.push({ name: 'bed', where: b.where, kind: b.kind, steps: b.steps, time: bedService.hoursText(b.minutes) });
  actions.push({ name: 'sleep', shelter: Boolean(shelter?.here), kind: shelter?.kind || null, hasShelter: Boolean(shelter) });
  return actions;
}

/**
 * Модель «Дел» для слайма: данные экрана и действия. unlocked(feature) — путь новичка; бот
 * подставляет can(ctx, f), сайт — путь игрока из базы.
 */
async function workModel(db, slime, { now = new Date(), unlocked = () => true } = {}) {
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  const [job, resources, shelter, gear, load, bosses] = await Promise.all([
    jobService.jobOf(db, slime.id), resourcesOf(db, cell, now), shelterOf(db, slime, now), gearOf(db, slime.id), items.overloadOf(db, slime.id), bossesOf(db, cell)
  ]);
  const monsters = combatSim.monstersAt({ terrain: cell.terrain, isStarterZone: cell.is_starter_zone, regionKey: cell.region_key, town: cell.is_town, now });
  const jobView = jobOf(job);
  if (jobView) jobView.here = Number(job.q) === Number(slime.q) && Number(job.r) === Number(slime.r);
  const sick = slime.sick_until && new Date(slime.sick_until) > now ? new Date(slime.sick_until).toISOString() : null;
  const tired = !slime.activity && slime.state !== 'dead' && Number(slime.fatigue) >= AFK.sleepAtFatigue && !shelter?.here;
  const beds = tired ? await bedService.bedOptions(db, slime, now) : [];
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
    actions: workActions(slime, { resources, shelter, monsters, bosses: shownBosses, beds }, unlocked)
  };
}

/** Экран «Дела» для игрока: слайм рода по slimeId (чужой или нет — свой). Рода без слаймов — null. */
async function workView(db, { user, house }, slimeId, { now = new Date() } = {}) {
  const { slime } = await resolveSlime(db, { user, house }, slimeId);
  if (!slime) return null;
  return workModel(db, slime, { now, unlocked: unlockedFor(user) });
}

module.exports = { workView, workModel, workActions, fightOf, shelterOf, restOf, gearOf, resourcesOf, FIGHT_ACTIONS };
