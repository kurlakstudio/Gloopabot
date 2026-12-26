'use strict';

// Дорога домой и сон (GDD §3.5.8): путь до убежища, свободное место у рода (гость), засыпание,
// «выбился из сил». Занятие «сон» начинается здесь — и с кнопки, и по приходу в постель.

const hex = require('../sim/hex');
const needs = require('../sim/needs');
const bedSim = require('../sim/bed');
const worldSim = require('../sim/world');
const { findPath } = require('../sim/pathfind');
const { minutesToMs } = require('../sim/time');
const { isAuto } = require('../sim/autoplay');
const world = require('../repositories/world');
const players = require('../repositories/players');
const events = require('../repositories/events');
const items = require('../repositories/items');
const roadsRepo = require('../repositories/roads');
const land = require('../repositories/land');
const houseService = require('./houseService');
const { BUILDINGS } = require('../constants/buildings');
const { FATIGUE } = require('../constants/needs');
const { AFK, BED } = require('../constants/afk');

const SLEEP_EVENT = 'slime.activity'; // конец сна — обычное событие занятия (activityService)

/** Путь слайма до клетки: клеток, игровых минут и усталости на дорогу; null — не дойти. */
async function routeTo(db, slime, cell, now) {
  const fx = worldSim.effectsAt(now);
  const terrainAt = worldSim.seasonalTerrain(await world.loadTerrainMap(db), fx.flooded);
  const route = findPath({ q: slime.q, r: slime.r }, { q: cell.q, r: cell.r }, terrainAt, { roads: await roadsRepo.activeRoads(db) });
  if (!route) return null;
  const slow = (await items.stepFactorOf(db, slime.id)).factor * (needs.isExhausted(slime.fatigue) ? BED.lastStrengthStep : 1);
  return {
    steps: route.path.length,
    minutes: route.minutes * fx.stepMultiplier * slow,
    fatigue: route.minutes * FATIGUE.perMinute.move * fx.fatigueMultiplier
  };
}

/**
 * Куда идти спать (sim/bed.js): своё убежище; нет его, оно далеко или не дойти — рабочее место не
 * дальше AFK.shelterMaxCells (GDD §3.14.8). Путь считается, только когда он нужен.
 */
async function shelterForBed(db, slime, reactions, now) {
  const own = await houseService.activeShelter(db, slime.id, now);
  const bed = own && await wayToBed(db, slime, own, reactions, now);
  const tooFar = !bed || hex.distance(slime, bed) > bedSim.reachCells(bedSim.sleepPlace(reactions))
    || (needs.isExhausted(slime.fatigue) && (bed.steps ?? 0) > BED.lastStrengthCells);
  if (!tooFar) return bed;
  const work = await houseService.workBedOf(db, slime.id);
  if (!work || hex.distance(slime, work) > AFK.shelterMaxCells) return bed;
  return (await wayToBed(db, slime, work, reactions, now)) || bed;
}

/** Постель и дорога до неё; null — не дойти. */
async function wayToBed(db, slime, s, reactions, now) {
  const at = { q: s.q, r: s.r };
  const cells = hex.distance(slime, at);
  if (!cells || Number(slime.fatigue) < BED.minSleepAt || cells > bedSim.reachCells(bedSim.sleepPlace(reactions))) return at;
  const route = await routeTo(db, slime, at, now);
  return route && { ...at, steps: route.steps, fatigue: route.fatigue };
}

/** Есть ли в постройке рода место для гостя: своё место жильца тоже считается. */
async function hasRoom(db, slime, b, now) {
  if (Number(b.house_id) !== Number(slime.house_id) || b.status !== 'active' || !houseService.HOME_KINDS.includes(b.kind)) return false;
  const cur = await houseService.shelterOf(db, slime.id);
  if (Number(cur?.building_id) === Number(b.id)) return true;
  return (await houseService.occupants(db, b.id, now)) < BUILDINGS[b.kind].shelter.capacity;
}

/**
 * Куда можно «идти и спать»: home — своё убежище, near — ближайшее место у рода (нет, если это и
 * есть дом), work — рабочее место (GDD §3.14.8), если слайм не на нём и оно не из первых двух. Без сил — только не дальше последних сил. Каждое — { where, buildingId, kind, q, r, steps, minutes }.
 */
async function bedOptions(db, slime, now) {
  const out = [];
  const add = async (where, b) => {
    const route = await routeTo(db, slime, b, now);
    if (!route || (needs.isExhausted(slime.fatigue) && route.steps > BED.lastStrengthCells)) return false;
    out.push({ where, buildingId: Number(b.building_id ?? b.id), kind: b.kind, q: Number(b.q), r: Number(b.r), steps: route.steps, minutes: Math.round(route.minutes) });
    return true;
  };
  const own = await houseService.activeShelter(db, slime.id, now);
  if (own) await add('home', own);
  const { rows } = await db.query(
    "SELECT * FROM buildings WHERE house_id = $1 AND status = 'active' AND upgrade_of IS NULL AND kind = ANY($2::text[])",
    [slime.house_id, houseService.HOME_KINDS]
  );
  rows.sort((a, b) => hex.distance(a, slime) - hex.distance(b, slime) || a.id - b.id);
  for (const b of rows) {
    if (Number(b.id) === Number(own?.building_id)) break; // дальше дома «ближайшее» не ищем
    if (await hasRoom(db, slime, b, now) && await add('near', b)) break;
  }
  const work = await houseService.workBedOf(db, slime.id);
  if (work && hex.distance(slime, work) > 0 && !out.some((b) => b.buildingId === work.building_id)) await add('work', work);
  return out;
}

/** Здоровье и выносливость бодрствующего слайма на сейчас. */
function awakeVitals(slime, now) {
  const max = needs.maxStats(slime.food_slots, now);
  return {
    hp: needs.currentHp({ hp: slime.hp, hpAt: slime.hp_at, max: max.hp, now, sickUntil: slime.sick_until }),
    stamina: needs.currentStamina({ stamina: slime.stamina, staminaAt: slime.stamina_at, max: max.stamina, now })
  };
}

/**
 * Уложить слайма спать на его клетке (слайм заблокирован и свободен). Своё убежище — быстрее и с
 * отдыхом; guestOf — постройка рода, где он гость на один сон, если место ещё есть; на рабочем
 * месте (GDD §3.14.8) — как в шалаше.
 * @returns {{ dueAt: Date, minutes: number, shelter: boolean }}
 */
async function beginSleep(db, slime, now, { napMinutes = 0, guestOf = null } = {}) {
  let home = null;
  let guest = null;
  if (await houseService.sleepsInShelter(db, slime, now)) {
    home = BUILDINGS[(await houseService.shelterOf(db, slime.id)).kind].shelter;
  } else if (guestOf) {
    const b = await land.getBuilding(db, guestOf, { forUpdate: true });
    if (b && Number(b.q) === Number(slime.q) && Number(b.r) === Number(slime.r) && await hasRoom(db, slime, b, now)) {
      home = BUILDINGS[b.kind].shelter;
      guest = Number(b.id);
    }
  }
  let work = null;
  if (!home) {
    const w = await houseService.workBedOf(db, slime.id);
    if (w && w.q === Number(slime.q) && w.r === Number(slime.r)) { home = houseService.WORK_BED; work = w.building_id; }
  }
  // Здоровье и выносливость — на момент засыпания: дальше во сне они растут вдвое быстрее.
  const v = awakeVitals(slime, now);
  await players.updateSlimeNeeds(db, slime.id, { hp: v.hp, hp_at: now, stamina: v.stamina, stamina_at: now });
  await players.setWearyAt(db, slime.id, null);
  const minutes = Math.max(needs.sleepMinutes(slime.fatigue, home), napMinutes);
  const dueAt = new Date(now.getTime() + minutesToMs(minutes));
  const eventId = await events.scheduleEvent(db, { type: SLEEP_EVENT, dueAt, payload: { slimeId: slime.id } });
  await players.updateSlimeState(db, slime.id, {
    q: slime.q, r: slime.r, activityEventId: eventId,
    activity: { type: 'sleep', shelter: Boolean(home), ...(guest ? { guest } : {}), ...(work ? { work } : {}), minutes, started_at: now.toISOString() }
  });
  return { dueAt, minutes, shelter: Boolean(home) };
}

/** Подпись времени в пути: «1:20». */
function hoursText(minutes) {
  const m = Math.max(1, Math.round(minutes));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

/**
 * «🥱 Выбился из сил»: слайм без АФК и самоиграйки закончил дело на усталости 100 — одно сообщение
 * с кнопками, до следующего сна. @returns {boolean} отправлено
 */
async function noteWeary(db, slimeId, now) {
  const slime = await players.getSlime(db, slimeId);
  if (!slime || slime.state === 'dead' || slime.activity || slime.weary_at || isAuto(slime) || !needs.isExhausted(slime.fatigue)) return false;
  await players.setWearyAt(db, slime.id, now);
  const owner = await players.getSlimeOwner(db, slime.id);
  const beds = await bedOptions(db, slime, now);
  await events.enqueueMessage(db, {
    chatId: owner.user_id,
    payload: {
      key: 'bed.weary', slimeId: slime.id, params: { name: slime.name },
      buttons: [
        ...beds.map((b) => ({ key: `bed.btn_${b.where}`, params: { steps: b.steps, time: hoursText(b.minutes) }, keys: { kind: `building.${b.kind}` }, data: `a:bed:${b.where}` })),
        { key: 'bed.btn_here', data: 'a:sleep' }
      ]
    }
  });
  return true;
}

module.exports = { routeTo, shelterForBed, bedOptions, beginSleep, noteWeary, hoursText };
