'use strict';

// Запасы ресурсов территорий и рейд-боссы (GDD §3.6.1; техдизайн слоя 6, §2).

const worldSim = require('../sim/world');
const { EXTRACTION_OF } = require('../constants/buildings');

/** Число клеток каждого ландшафта на территории. */
async function terrainCounts(db, territoryId) {
  const { rows } = await db.query(
    'SELECT terrain, count(*)::int AS n FROM cells WHERE territory_id = $1 GROUP BY terrain',
    [territoryId]
  );
  return Object.fromEntries(rows.map((r) => [r.terrain, r.n]));
}

/** Стоит ли на территории действующая добывающая постройка ресурса (запас ×2, GDD §3.9.4). */
async function boosted(db, territoryId, resource) {
  const kind = EXTRACTION_OF[resource];
  if (!kind) return false;
  const { rows } = await db.query(
    "SELECT 1 FROM buildings WHERE territory_id = $1 AND kind = $2 AND status = 'active' LIMIT 1", [territoryId, kind]
  );
  return rows.length > 0;
}

/**
 * Запас ресурса с блокировкой; строка создаётся при первом обращении (запас = максимум).
 * Максимум сверяется с добывающей постройкой: появилась — запас вырос, пропала — обрезан.
 * @returns {{amount, max}|null} null — ресурса на территории нет вовсе
 */
async function lockReserve(db, territoryId, resource) {
  const counts = await terrainCounts(db, territoryId);
  const boost = await boosted(db, territoryId, resource);
  const max = worldSim.reserveMax(resource, counts, boost);
  if (!max) return null;
  await db.query(
    `INSERT INTO territory_reserves (territory_id, resource, amount, max) VALUES ($1, $2, $3, $3)
     ON CONFLICT (territory_id, resource) DO NOTHING`,
    [territoryId, resource, max]
  );
  const { rows } = await db.query(
    'SELECT amount, max FROM territory_reserves WHERE territory_id = $1 AND resource = $2 FOR UPDATE',
    [territoryId, resource]
  );
  const r = rows[0];
  // Пересчёт — только при смене «с постройкой / без»: максимум, заданный иначе, не трогаем.
  const other = worldSim.reserveMax(resource, counts, !boost);
  if (Number(r.max) === max || Number(r.max) !== other) return r;
  const amount = worldSim.resyncReserve(Number(r.amount), Number(r.max), max);
  await db.query('UPDATE territory_reserves SET amount = $3, max = $4 WHERE territory_id = $1 AND resource = $2', [territoryId, resource, amount, max]);
  return { ...r, amount, max };
}

/** Запасы территории без блокировки: [{resource, amount, max}] (только тронутые добычей). */
async function listReserves(db, territoryId) {
  const { rows } = await db.query(
    'SELECT resource, amount, max FROM territory_reserves WHERE territory_id = $1 ORDER BY resource',
    [territoryId]
  );
  return rows;
}

async function setReserve(db, territoryId, resource, amount, { depletedAt = null } = {}) {
  await db.query(
    'UPDATE territory_reserves SET amount = $3, depleted_at = $4 WHERE territory_id = $1 AND resource = $2',
    [territoryId, resource, amount, depletedAt]
  );
}

async function spawnBoss(db, { territoryId, resource, bossKey, hp, at }) {
  const { rows } = await db.query(
    `INSERT INTO raid_bosses (territory_id, resource, boss_key, hp, max_hp, spawned_at) VALUES ($1, $2, $3, $4, $4, $5)
     ON CONFLICT (territory_id, resource) WHERE defeated_at IS NULL DO NOTHING RETURNING *`,
    [territoryId, resource, bossKey, hp, at]
  );
  return rows[0] || null;
}

async function listAliveBosses(db, territoryId) {
  const { rows } = await db.query(
    'SELECT * FROM raid_bosses WHERE territory_id = $1 AND defeated_at IS NULL ORDER BY id',
    [territoryId]
  );
  return rows;
}

async function getBoss(db, bossId) {
  const { rows } = await db.query('SELECT * FROM raid_bosses WHERE id = $1', [bossId]);
  return rows[0] || null;
}

/** Нанести урон живому боссу. @returns {object|null} босс после удара; null — уже повержен */
async function hitBoss(db, bossId, slimeId, damage) {
  const { rows } = await db.query(
    `UPDATE raid_bosses SET hp = GREATEST(0, hp - $2) WHERE id = $1 AND defeated_at IS NULL RETURNING *`,
    [bossId, damage]
  );
  if (!rows[0]) return null;
  await db.query(
    `INSERT INTO raid_damage (boss_id, slime_id, damage) VALUES ($1, $2, $3)
     ON CONFLICT (boss_id, slime_id) DO UPDATE SET damage = raid_damage.damage + EXCLUDED.damage`,
    [bossId, slimeId, damage]
  );
  return rows[0];
}

async function markDefeated(db, bossId, at) {
  await db.query('UPDATE raid_bosses SET defeated_at = $2 WHERE id = $1', [bossId, at]);
}

async function listDamage(db, bossId) {
  const { rows } = await db.query('SELECT slime_id, damage FROM raid_damage WHERE boss_id = $1 ORDER BY damage DESC', [bossId]);
  return rows;
}

/** Победа на охоте: счёт по видам решает, какой босс проснётся (GDD §3.6.1). */
async function countKill(db, territoryId, monster, at) {
  await db.query(
    `INSERT INTO territory_kills (territory_id, monster, kills, last_at) VALUES ($1, $2, 1, $3)
     ON CONFLICT (territory_id, monster) DO UPDATE SET kills = territory_kills.kills + 1, last_at = EXCLUDED.last_at`,
    [territoryId, monster, at]
  );
}

/** Счёт побед территории — и обнулить: босс проснулся, дальше заново. */
async function takeKills(db, territoryId) {
  const { rows } = await db.query('DELETE FROM territory_kills WHERE territory_id = $1 RETURNING monster, kills, last_at', [territoryId]);
  return rows;
}

module.exports = {
  countKill, takeKills,
  terrainCounts, boosted, lockReserve, listReserves, setReserve, spawnBoss, listAliveBosses, getBoss, hitBoss, markDefeated, listDamage
};
