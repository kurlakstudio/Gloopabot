'use strict';

// Вдохновение (техдизайн слоя 5): запас рода, срок у слайма, история активаций, платежи Stars.

const { INSPIRATION } = require('../constants/inspiration');

const STOCK = INSPIRATION.stockContainer;

/** Запас рода: [{ type_key, quantity }]. */
async function listStock(db, houseId) {
  const { rows } = await db.query(
    'SELECT type_key, quantity FROM items WHERE container_type = $1 AND container_id = $2 ORDER BY type_key',
    [STOCK, houseId]
  );
  return rows.map((r) => ({ type_key: r.type_key, quantity: Number(r.quantity) }));
}

async function addStock(db, houseId, typeKey, quantity) {
  await db.query(
    `INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (container_id, type_key) WHERE container_type = '${STOCK}'
     DO UPDATE SET quantity = items.quantity + EXCLUDED.quantity`,
    [typeKey, quantity, STOCK, houseId]
  );
}

/** Взять из запаса. @returns {boolean} хватило ли */
async function takeStock(db, houseId, typeKey, quantity = 1) {
  const { rows } = await db.query(
    'SELECT id, quantity FROM items WHERE container_type = $1 AND container_id = $2 AND type_key = $3 FOR UPDATE',
    [STOCK, houseId, typeKey]
  );
  const row = rows[0];
  if (!row || Number(row.quantity) < quantity) return false;
  if (Number(row.quantity) === quantity) await db.query('DELETE FROM items WHERE id = $1', [row.id]);
  else await db.query('UPDATE items SET quantity = quantity - $2 WHERE id = $1', [row.id, quantity]);
  return true;
}

async function setInspiration(db, slimeId, until, source) {
  await db.query('UPDATE slimes SET inspired_until = $2, inspiration_source = $3 WHERE id = $1', [slimeId, until, source]);
}

async function setAutoRenew(db, slimeId, on) {
  await db.query('UPDATE slimes SET auto_renew = $2 WHERE id = $1', [slimeId, on]);
}

async function addActivation(db, { slimeId, userId, source, typeKey = null, startsAt, endsAt }) {
  await db.query(
    `INSERT INTO inspiration_activations (slime_id, user_id, source, type_key, starts_at, ends_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [slimeId, userId, source, typeKey, startsAt, endsAt]
  );
}

async function markTrialUsed(db, userId, at) {
  await db.query('UPDATE users SET trial_used_at = $2 WHERE user_id = $1', [userId, at]);
}

/** Записать платёж. @returns {boolean} новый ли (false — этот платёж уже обработан) */
async function insertPayment(db, { userId, product, quantity, amount, currency, chargeId }) {
  const { rowCount } = await db.query(
    `INSERT INTO payments (user_id, product, quantity, amount, currency, telegram_charge_id)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (telegram_charge_id) DO NOTHING`,
    [userId, product, quantity, amount, currency, chargeId]
  );
  return rowCount === 1;
}

async function getPayment(db, chargeId, { forUpdate = false } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM payments WHERE telegram_charge_id = $1${forUpdate ? ' FOR UPDATE' : ''}`,
    [chargeId]
  );
  return rows[0] || null;
}

async function markRefunded(db, chargeId, at) {
  await db.query("UPDATE payments SET status = 'refunded', refunded_at = $2 WHERE telegram_charge_id = $1", [chargeId, at]);
}

/** Сколько навыков освоил слайм (порог нового слайма). */
async function countMastered(db, slimeId) {
  const { rows } = await db.query('SELECT count(*)::int AS n FROM slime_skills WHERE slime_id = $1 AND mastered_at IS NOT NULL', [slimeId]);
  return rows[0].n;
}

module.exports = {
  listStock, addStock, takeStock, setInspiration, setAutoRenew, addActivation, markTrialUsed,
  insertPayment, getPayment, markRefunded, countMastered
};
