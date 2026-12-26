'use strict';

// Имена слаймов, родов и владений: переименования игроков (GDD §4.2, §3.8.3).

/** Титул → таблица единицы карты (GDD §3.8.3). */
const TABLES = Object.freeze({ barony: 'territories', county: 'districts', duchy: 'regions', kingdom: 'biomes' });
const LANDS_LOCK = 660066; // advisory-замок имён владений

async function lockSlime(db, houseId, slimeId) {
  const { rows } = await db.query('SELECT id, name, renames FROM slimes WHERE id = $1 AND house_id = $2 FOR UPDATE', [slimeId, houseId]);
  return rows[0] || null;
}

async function lockHouse(db, houseId) {
  const { rows } = await db.query('SELECT id, name, renames FROM houses WHERE id = $1 FOR UPDATE', [houseId]);
  return rows[0] || null;
}

/** Новое имя и +1 к счёту. @returns {boolean} false — занято (транзакцию после этого надо откатить) */
async function setCounted(db, table, id, name) {
  try {
    await db.query(`UPDATE ${table} SET name = $2, renames = renames + 1 WHERE id = $1`, [id, name]);
    return true;
  } catch (err) {
    if (err.code === '23505') return false;
    throw err;
  }
}
const setSlimeName = (db, id, name) => setCounted(db, 'slimes', id, name);
const setHouseName = (db, id, name) => setCounted(db, 'houses', id, name);

const lockLands = (db) => db.query('SELECT pg_advisory_xact_lock($1)', [LANDS_LOCK]);

/** Единицы карты под титулом рода, от королевства к баронствам. */
async function holdings(db, houseId) {
  const { rows } = await db.query(
    `SELECT 'kingdom' AS kind, 1 AS o, b.id, b.name_ru, b.name_en FROM titles ti JOIN biomes b ON b.id = ti.unit_id WHERE ti.kind = 'kingdom' AND ti.house_id = $1
     UNION ALL
     SELECT 'duchy', 2, g.id, g.name_ru, g.name_en FROM titles ti JOIN regions g ON g.id = ti.unit_id WHERE ti.kind = 'duchy' AND ti.house_id = $1
     UNION ALL
     SELECT 'county', 3, d.id, d.name_ru, d.name_en FROM titles ti JOIN districts d ON d.id = ti.unit_id WHERE ti.kind = 'county' AND ti.house_id = $1
     UNION ALL
     SELECT 'barony', 4, t.id, t.name_ru, t.name_en FROM territories t WHERE t.owner_house_id = $1
     ORDER BY o, id`,
    [houseId]
  );
  return rows.map(({ o, ...u }) => u);
}

/** Есть ли у другой единицы той же ступени такое имя — нынешнее или данное миром. */
async function landNameTaken(db, kind, id, name) {
  const { rows } = await db.query(
    `SELECT 1 FROM ${TABLES[kind]} WHERE id <> $1 AND lower($2) IN (lower(name_ru), lower(name_en), lower(base_name_ru), lower(base_name_en)) LIMIT 1`,
    [id, name]
  );
  return rows.length > 0;
}

/** Имя игрока — на обоих языках; данное миром при первом переименовании — в base_name_*. */
async function setLandName(db, kind, id, name) {
  await db.query(
    `UPDATE ${TABLES[kind]} SET base_name_ru = COALESCE(base_name_ru, name_ru), base_name_en = COALESCE(base_name_en, name_en),
            name_ru = $2, name_en = $2 WHERE id = $1`,
    [id, name]
  );
}

module.exports = { TABLES, lockSlime, lockHouse, setSlimeName, setHouseName, lockLands, holdings, landNameTaken, setLandName };
