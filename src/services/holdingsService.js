'use strict';

// «Владения рода» (GDD §8.7): всё, чем владеет род, одним обзором — постройки и стройки по
// территориям, должности, склады и запас рода. Только чтение: ничего не меняет.

const land = require('../repositories/land');
const roadsRepo = require('../repositories/roads');
const jobs = require('../repositories/jobs');
const inspirationRepo = require('../repositories/inspiration');
const houseService = require('./houseService');
const jobService = require('./jobService');
const buildingSim = require('../sim/building');
const holdingsSim = require('../sim/holdings');
const hex = require('../sim/hex');
const intruderService = require('./intruderService');

// Постройки со складом — из BUILDINGS (склад рода, усадьба, шалаш, добывающие, GDD §3.9.4).
const { STORAGE_KINDS } = houseService;

/**
 * @param {object} from клетка выбранного слайма { q, r } — от неё шаги до построек
 * @returns {{ territories, attention, upkeep, roads, storages, coins }}
 */
async function overview(db, houseId, from, now = new Date()) {
  const buildings = await land.listHoldings(db, houseId);
  const posts = await jobs.listOfHouse(db, houseId, jobService.applicationsSince(now));
  const jobOf = new Map(posts.map((j) => [Number(j.building_id), j]));
  const raiders = await intruderService.raidersOf(db, buildings.map((b) => b.id)); // кто грабит сейчас (GDD §6.3.3)
  const list = buildings.map((b) => ({
    ...b,
    steps: hex.distance(from, b),
    pct: b.status === 'site' ? Math.floor(buildingSim.progress(b.kind, b.used || {}) * 100) : null,
    stalled: holdingsSim.stalled(b),
    job: jobOf.get(Number(b.id)) || null,
    raiders: raiders.get(Number(b.id)) || []
  }));
  const storages = [];
  for (const b of list) {
    if (!STORAGE_KINDS.includes(b.kind) || !['active', 'neglected'].includes(b.status)) continue;
    const content = await houseService.listStorage(db, b.id);
    storages.push({ building: b, types: new Set(content.map((i) => i.type_key)).size, max: await houseService.storageSlots(db, b) });
  }
  const coins = (await inspirationRepo.listStock(db, houseId)).filter((x) => x.type_key.startsWith('coin_'));
  const roads = await roadsRepo.countOfHouse(db, houseId); // действующие дороги рода — тоже в содержании (GDD §3.9.10)
  return { territories: holdingsSim.byTerritory(list), attention: holdingsSim.attention(list, posts), upkeep: holdingsSim.weeklyUpkeep(list, roads), roads, storages, coins };
}

/** Склад рода (шалаша, усадьбы) по id — только свой и действующий; иначе null. */
async function storageOf(db, houseId, buildingId) {
  const b = await land.getBuilding(db, buildingId);
  if (!b || Number(b.house_id) !== Number(houseId) || !STORAGE_KINDS.includes(b.kind) || !['active', 'neglected'].includes(b.status)) return null;
  return { building: b, content: await houseService.listStorage(db, b.id), max: await houseService.storageSlots(db, b) };
}

module.exports = { overview, storageOf, STORAGE_KINDS };
