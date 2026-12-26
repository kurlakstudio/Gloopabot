'use strict';

// Мир (клетки, территории, районы, регионы). db — пул (database) или клиент транзакции.

const hex = require('../sim/hex');
const { TERRAINS } = require('../constants/terrain');
const { pollutionSql } = require('./pollution');

const PASSABLE = Object.keys(TERRAINS).filter((k) => TERRAINS[k].passable);
// Рождение — где растёт еда (GDD §15.4, §9.2): первые шаги пути — собрать и съесть (сырьём или
// приготовив), карта открывается после сбора. Поле со злаками — да, пойма (травы, тростник, глина) — нет.
const { hasFoodAt } = require('../sim/gathering');
const WITH_FOOD = PASSABLE.filter((k) => hasFoodAt(k));

// Мир в слое 1 статичен: ландшафт кэшируется в памяти процесса (≈1 300 клеток).
let terrainCache = null;

async function loadTerrainMap(db) {
  if (terrainCache) return terrainCache;
  const { rows } = await db.query('SELECT q, r, terrain FROM cells');
  const map = new Map(rows.map((c) => [hex.key(c.q, c.r), c.terrain]));
  terrainCache = (q, r) => map.get(hex.key(q, r)) || null;
  return terrainCache;
}

// Территории стартовой зоны не меняются — кэш, как у ландшафта.
let zoneCache = null;

/** (q, r) → 'starter' | 'land' (территория вне стартовой зоны) | null (без территории, вне карты). */
async function loadZoneMap(db) {
  if (zoneCache) return zoneCache;
  const { rows } = await db.query(
    `SELECT c.q, c.r, t.is_starter_zone FROM cells c JOIN territories t ON t.id = c.territory_id`
  );
  const map = new Map(rows.map((c) => [hex.key(c.q, c.r), c.is_starter_zone ? 'starter' : 'land']));
  zoneCache = (q, r) => map.get(hex.key(q, r)) || null;
  return zoneCache;
}

function resetTerrainCache() {
  terrainCache = null;
  zoneCache = null;
}

/** Клетка с адресом «регион › район › территория»; spoiled и pollution — следы переработки (GDD §3.9.9). */
async function getCellInfo(db, q, r) {
  const { rows } = await db.query(
    `SELECT c.q, c.r, c.terrain, c.spoiled, ${pollutionSql('c')} AS pollution,
            t.id AS territory_id, t.name_ru AS territory_ru, t.name_en AS territory_en, t.is_starter_zone,
            d.id AS district_id, d.name_ru AS district_ru, d.name_en AS district_en,
            g.key AS region_key, g.name_ru AS region_ru, g.name_en AS region_en,
            -- Клетка ратуши — город: без сбора и зверей (GDD §3.9.6).
            EXISTS (SELECT 1 FROM buildings b WHERE b.q = c.q AND b.r = c.r AND b.kind = 'town_hall'
                     AND b.upgrade_of IS NULL AND b.status IN ('active', 'neglected')) AS is_town
       FROM cells c
       LEFT JOIN territories t ON t.id = c.territory_id
       LEFT JOIN districts d ON d.id = t.district_id
       LEFT JOIN regions g ON g.id = d.region_id
      WHERE c.q = $1 AND c.r = $2`,
    [q, r]
  );
  return rows[0] || null;
}

async function listTerritoriesOfDistrict(db, districtId) {
  const { rows } = await db.query(
    'SELECT id, name_ru, name_en, is_starter_zone FROM territories WHERE district_id = $1 ORDER BY id',
    [districtId]
  );
  return rows;
}

/** Клетки, где ресурс уничтожен переработкой (GDD §3.9.9), — множество ключей hex.key. */
async function spoiledCells(db, resource) {
  const { rows } = await db.query('SELECT q, r FROM cells WHERE $1 = ANY(spoiled)', [resource]);
  return new Set(rows.map((c) => hex.key(c.q, c.r)));
}

/**
 * Клетки не дальше radius от center — для целей самоиграйки (GDD §3.5.7): ландшафт, территория, город ли это и
 * стоит ли там постройка не рода houseId.
 */
async function listCellsNear(db, center, radius, houseId) {
  const { rows } = await db.query(
    `SELECT c.q, c.r, c.terrain, c.spoiled, c.territory_id, COALESCE(t.is_starter_zone, false) AS is_starter_zone,
            EXISTS (SELECT 1 FROM buildings b WHERE b.q = c.q AND b.r = c.r AND b.kind = 'town_hall'
                     AND b.upgrade_of IS NULL AND b.status IN ('active', 'neglected')) AS is_town,
            EXISTS (SELECT 1 FROM buildings b WHERE b.q = c.q AND b.r = c.r AND b.house_id <> $4
                     AND b.status IN ('active', 'neglected')) AS foreign_building
       FROM cells c LEFT JOIN territories t ON t.id = c.territory_id
      WHERE c.q BETWEEN $1::int - $3::int AND $1::int + $3::int AND c.r BETWEEN $2::int - $3::int AND $2::int + $3::int
      ORDER BY c.q, c.r`, [center.q, center.r, radius, houseId]
  );
  return rows.filter((c) => hex.distance(c, center) <= radius);
}

/** Все клетки территории с ландшафтом (карта: постоянная клетка рейд-босса). */
async function listTerritoryCells(db, territoryId) {
  const { rows } = await db.query('SELECT q, r, terrain FROM cells WHERE territory_id = $1 ORDER BY q, r', [territoryId]);
  return rows;
}

/** Клетка территории, ближайшая к её середине, — цель для «Идти к…». */
async function getTerritoryCenterCell(db, territoryId) {
  const { rows } = await db.query('SELECT q, r FROM cells WHERE territory_id = $1', [territoryId]);
  if (!rows.length) return null;
  const mq = rows.reduce((s, c) => s + c.q, 0) / rows.length;
  const mr = rows.reduce((s, c) => s + c.r, 0) / rows.length;
  return rows.reduce((best, c) =>
    (Math.hypot(c.q - mq, c.r - mr) < Math.hypot(best.q - mq, best.r - mr) ? c : best));
}

/** Клетка появления нового слайма: центр мира (0, 0) — середина стартовой зоны. */
async function getSpawnCell(db) {
  const { rows } = await db.query(
    `SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE t.is_starter_zone ORDER BY abs(c.q) + abs(c.r) + abs(c.q + c.r), c.q, c.r LIMIT 1`
  );
  if (!rows[0]) throw new Error('[WORLD] Мир не сгенерирован: нет стартовой зоны (npm run world:generate)');
  return rows[0];
}

/**
 * Клетка появления нового слайма и воскрешения (GDD §15.4, §3.6): случайная проходимая клетка
 * стартовой зоны, где растёт еда, — чтобы новички не стояли все на одной клетке.
 * @param {function} random () → [0, 1)
 */
async function getRandomSpawnCell(db, random = Math.random) {
  const { rows } = await db.query(
    `SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE t.is_starter_zone AND c.terrain = ANY($1) ORDER BY c.q, c.r`,
    [WITH_FOOD.length ? WITH_FOOD : PASSABLE]
  );
  if (!rows.length) return getSpawnCell(db);
  return rows[Math.min(rows.length - 1, Math.floor(random() * rows.length))];
}

async function getStarterTerritory(db) {
  const spawn = await getSpawnCell(db);
  const { rows } = await db.query('SELECT territory_id FROM cells WHERE q = $1 AND r = $2', [spawn.q, spawn.r]);
  return rows[0].territory_id;
}

/**
 * Все клетки биома для карты биома (GDD §15.5): ландшафт, территория, район, регион и названия.
 * Биом один (Междуречье, ≈1 300 клеток) — читаются целиком.
 */
async function listBiomeCells(db) {
  const { rows } = await db.query(
    `SELECT c.q, c.r, c.terrain, c.territory_id, t.name_ru AS territory_ru, t.name_en AS territory_en,
            t.district_id, d.name_ru AS district_ru, d.name_en AS district_en, d.region_id, COALESCE(t.is_starter_zone, false) AS starter,
            g.key AS region_key, g.name_ru AS region_ru, g.name_en AS region_en,
            b.name_ru AS biome_ru, b.name_en AS biome_en
       FROM cells c
       LEFT JOIN territories t ON t.id = c.territory_id
       LEFT JOIN districts d ON d.id = t.district_id
       LEFT JOIN regions g ON g.id = d.region_id
       LEFT JOIN biomes b ON b.id = g.biome_id
      ORDER BY c.r, c.q`
  );
  return rows;
}

/**
 * Страны на карте биома (GDD §15.5): владельцы территорий и роды с господином и названием.
 * first — имя первого слайма рода (подпись, если у рода нет имени).
 */
async function listRealmOwnership(db) {
  const { rows: territories } = await db.query(
    'SELECT id, owner_house_id FROM territories WHERE owner_house_id IS NOT NULL ORDER BY id'
  );
  const { rows: houses } = await db.query(
    `SELECT h.id, h.liege_house_id, h.name, h.realm_name,
            (SELECT s.name FROM slimes s WHERE s.house_id = h.id ORDER BY s.ordinal LIMIT 1) AS first
       FROM houses h ORDER BY h.id`
  );
  return { territories, houses };
}

module.exports = {
  loadTerrainMap, loadZoneMap, resetTerrainCache, getCellInfo, listCellsNear, spoiledCells, listTerritoriesOfDistrict,
  getTerritoryCenterCell, listTerritoryCells, getSpawnCell, getRandomSpawnCell, getStarterTerritory, listBiomeCells, listRealmOwnership
};
