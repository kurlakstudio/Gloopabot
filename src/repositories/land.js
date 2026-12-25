'use strict';

// Земля и постройки (GDD §3.8.1, §3.9; техдизайн слоя 7). Снесённое на стройку — items в
// контейнере 'site' (id постройки); кто что снёс — site_contributions (для возврата).
// Сданное на содержание и ремонт (GDD §3.9.5) — items в контейнере 'restore' (id постройки).

const SITE = 'site';
const RESTORE = 'restore';

async function getTerritory(db, territoryId, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM territories WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [territoryId]);
  return rows[0] || null;
}

/** Владелец территории для экрана: id рода, его имя и имя первого слайма. */
async function ownerInfo(db, territoryId) {
  const { rows } = await db.query(
    `WITH RECURSIVE up AS (
        SELECT h.id, h.liege_house_id, h.realm_name, 0 AS depth FROM territories t JOIN houses h ON h.id = t.owner_house_id WHERE t.id = $1
        UNION ALL
        SELECT h.id, h.liege_house_id, h.realm_name, up.depth + 1 FROM houses h JOIN up ON h.id = up.liege_house_id WHERE up.depth < 20
      )
     SELECT t.owner_house_id, t.access, t.toll_coin, t.toll_amount, h.name AS house_name,
            (SELECT s.name FROM slimes s WHERE s.house_id = h.id ORDER BY s.ordinal LIMIT 1) AS first_slime,
            (SELECT realm_name FROM up WHERE liege_house_id IS NULL LIMIT 1) AS realm_name
       FROM territories t LEFT JOIN houses h ON h.id = t.owner_house_id WHERE t.id = $1`,
    [territoryId]
  );
  return rows[0] || null;
}

async function setOwner(db, territoryId, houseId, at) {
  await db.query(
    `UPDATE territories SET owner_house_id = $2, claimed_at = $3,
            access = CASE WHEN $2::int IS NULL THEN 'open' ELSE access END
      WHERE id = $1`,
    [territoryId, houseId, houseId ? at : null]
  );
  // Титулы следуют за контролем земли (GDD §3.8.3; слой 9a).
  await require('./realm').recomputeTitles(db);
}

async function setAccess(db, territoryId, { access, tollCoin = null, tollAmount = null }) {
  await db.query('UPDATE territories SET access = $2, toll_coin = $3, toll_amount = $4 WHERE id = $1',
    [territoryId, access, tollCoin, tollAmount]);
}

async function listOwnedTerritories(db) {
  const { rows } = await db.query('SELECT * FROM territories WHERE owner_house_id IS NOT NULL ORDER BY id');
  return rows;
}

async function createBuilding(db, { territoryId, q, r, kind, houseId, quarterOf = null }) {
  const { rows } = await db.query(
    'INSERT INTO buildings (territory_id, q, r, kind, house_id, quarter_of) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
    [territoryId, q, r, kind, houseId, quarterOf]
  );
  return rows[0];
}

async function getBuilding(db, id, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM buildings WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] || null;
}

/** Постройка на клетке (кроме разрушенных и отменённых). */
/**
 * Все постройки клетки (кроме разрушенных и отменённых): основная — первой, затем кварталы
 * ратуши (GDD §3.9.6), шалаши (клетку не занимают, §3.9.4) и стройки улучшений.
 */
async function buildingsAt(db, q, r) {
  const { rows } = await db.query(
    `SELECT * FROM buildings WHERE q = $1 AND r = $2 AND status NOT IN ('ruined', 'cancelled')
      ORDER BY (upgrade_of IS NOT NULL), (quarter_of IS NOT NULL), (kind = 'hut'), id`, [q, r]
  );
  return rows;
}

async function buildingAt(db, q, r) {
  // Основная постройка клетки; кварталы, шалаши и стройки улучшений — после неё.
  return (await buildingsAt(db, q, r))[0] || null;
}

/** Занята ли клетка под новую постройку: шалаш, кварталы и улучшения клетку не занимают. */
async function cellOccupied(db, q, r) {
  return (await buildingsAt(db, q, r)).some((b) => b.kind !== 'hut' && !b.upgrade_of && !b.quarter_of);
}

async function listBuildings(db, territoryId) {
  const { rows } = await db.query(
    `SELECT b.*, h.name AS house_name,
            (SELECT s.name FROM slimes s WHERE s.house_id = b.house_id ORDER BY s.ordinal LIMIT 1) AS first_slime
       FROM buildings b LEFT JOIN houses h ON h.id = b.house_id
      WHERE b.territory_id = $1 AND b.status NOT IN ('ruined', 'cancelled') ORDER BY b.id`,
    [territoryId]
  );
  return rows;
}

/** Постройки и стройки рода по всему миру (карта биома): без разрушенных, отменённых и улучшений. */
async function listHouseBuildings(db, houseId) {
  const { rows } = await db.query(
    `SELECT id, q, r, kind, status, state, upgrade_of, name FROM buildings
      WHERE house_id = $1 AND status IN ('site', 'active', 'neglected') AND upgrade_of IS NULL
      ORDER BY id`,
    [houseId]
  );
  return rows;
}

/** Шалаши рода (GDD §3.9.4): стройки и стоящие, без развалившихся и отменённых. */
async function listHouseHuts(db, houseId) {
  const { rows } = await db.query(
    "SELECT * FROM buildings WHERE house_id = $1 AND kind = 'hut' AND status NOT IN ('ruined', 'cancelled') ORDER BY id",
    [houseId]
  );
  return rows;
}

async function setUsed(db, id, used) {
  await db.query('UPDATE buildings SET used = $2 WHERE id = $1', [id, JSON.stringify(used)]);
}

async function setStatus(db, id, status, { completedAt, durability, at } = {}) {
  // Заброшена (слой 9d-2): запоминаем когда — через 7 дней руины станут данжем.
  await db.query(
    `UPDATE buildings SET status = $2, completed_at = COALESCE($3, completed_at), durability = COALESCE($4, durability),
            abandoned_at = CASE WHEN $2 = 'abandoned' THEN COALESCE(abandoned_at, $5::timestamptz, now()) ELSE abandoned_at END
      WHERE id = $1`,
    [id, status, completedAt || null, durability ?? null, at || null]
  );
}

/** Снесённое на стройку: { type: n }. */
async function siteStock(db, buildingId, container = SITE) {
  const { rows } = await db.query(
    'SELECT type_key, SUM(quantity)::int AS n FROM items WHERE container_type = $1 AND container_id = $2 GROUP BY type_key',
    [container, buildingId]
  );
  return Object.fromEntries(rows.map((r) => [r.type_key, r.n]));
}

async function addSiteStock(db, buildingId, typeKey, quantity, container = SITE) {
  const { rows } = await db.query(
    'UPDATE items SET quantity = quantity + $3 WHERE id = (SELECT id FROM items WHERE container_type = $1 AND container_id = $2 AND type_key = $4 LIMIT 1 FOR UPDATE) RETURNING id',
    [container, buildingId, quantity, typeKey]
  );
  if (!rows[0]) {
    await db.query('INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ($1, $2, $3, $4)',
      [typeKey, quantity, container, buildingId]);
  }
}

/** Взять со стройки take = { type: n } (вложено в постройку — исчезает). */
async function takeSiteStock(db, buildingId, take, container = SITE) {
  for (const [typeKey, n] of Object.entries(take)) {
    let left = n;
    const { rows } = await db.query(
      'SELECT id, quantity FROM items WHERE container_type = $1 AND container_id = $2 AND type_key = $3 ORDER BY id FOR UPDATE',
      [container, buildingId, typeKey]
    );
    for (const r of rows) {
      if (left <= 0) break;
      const q = Number(r.quantity);
      if (q <= left) { await db.query('DELETE FROM items WHERE id = $1', [r.id]); left -= q; } else {
        await db.query('UPDATE items SET quantity = quantity - $2 WHERE id = $1', [r.id, left]);
        left = 0;
      }
    }
  }
}

async function clearSiteStock(db, buildingId, container = SITE) {
  await db.query('DELETE FROM items WHERE container_type = $1 AND container_id = $2', [container, buildingId]);
}

/** Сдано на содержание и ремонт постройки (GDD §3.9.5): { type: n }. */
const restoreStock = (db, buildingId) => siteStock(db, buildingId, RESTORE);
const addRestoreStock = (db, buildingId, typeKey, quantity) => addSiteStock(db, buildingId, typeKey, quantity, RESTORE);
const takeRestoreStock = (db, buildingId, take) => takeSiteStock(db, buildingId, take, RESTORE);
const clearRestoreStock = (db, buildingId) => clearSiteStock(db, buildingId, RESTORE);

async function addContribution(db, buildingId, slimeId, typeKey, quantity) {
  await db.query(
    `INSERT INTO site_contributions (building_id, slime_id, type_key, quantity) VALUES ($1, $2, $3, $4)
     ON CONFLICT (building_id, slime_id, type_key) DO UPDATE SET quantity = site_contributions.quantity + EXCLUDED.quantity`,
    [buildingId, slimeId, typeKey, quantity]
  );
}

async function listContributions(db, buildingId) {
  const { rows } = await db.query('SELECT * FROM site_contributions WHERE building_id = $1 ORDER BY slime_id, type_key', [buildingId]);
  return rows;
}

/**
 * «Владения рода» (GDD §8.7): все постройки и стройки рода по всему миру с территорией —
 * без разрушенных, отменённых и улучшений (улучшение показывается своей ратушей).
 */
async function listHoldings(db, houseId) {
  const { rows } = await db.query(
    `SELECT b.*, t.name_ru AS territory_ru, t.name_en AS territory_en,
            (SELECT COALESCE(SUM(i.quantity), 0)::int FROM items i WHERE i.container_type = $2 AND i.container_id = b.id) AS site_units
       FROM buildings b JOIN territories t ON t.id = b.territory_id
      WHERE b.house_id = $1 AND b.status IN ('site', 'active', 'neglected', 'abandoned') AND b.upgrade_of IS NULL
      ORDER BY b.territory_id, b.id`,
    [houseId, SITE]
  );
  return rows;
}

/**
 * Отметить уведомление хозяину о помощи (GDD §3.9.2), если прошлое было раньше since.
 * @returns {boolean} true — можно сообщать (отметка поставлена)
 */
async function claimHelpNotice(db, { buildingId, helperSlimeId, kind, now, since }) {
  const { rows } = await db.query(
    `INSERT INTO build_help_notices (building_id, helper_slime_id, kind, notified_at) VALUES ($1, $2, $3, $4)
     ON CONFLICT (building_id, helper_slime_id, kind) DO UPDATE SET notified_at = EXCLUDED.notified_at
       WHERE build_help_notices.notified_at < $5
     RETURNING 1`,
    [buildingId, helperSlimeId, kind, now, since]
  );
  return rows.length > 0;
}

module.exports = {
  claimHelpNotice,
  getTerritory, ownerInfo, setOwner, setAccess, listOwnedTerritories, createBuilding, getBuilding, buildingAt,
  listBuildings, listHouseBuildings, listHouseHuts, listHoldings, setUsed, setStatus, siteStock, addSiteStock, takeSiteStock, clearSiteStock, restoreStock, addRestoreStock, takeRestoreStock, clearRestoreStock, RESTORE, addContribution, listContributions, buildingsAt, cellOccupied
};
