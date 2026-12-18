'use strict';

// Казна рода (GDD §4.4): все монеты и вдохновение рода, без места на карте. Строки items в
// контейнере INSPIRATION.stockContainer ('house_stock', container_id = houses.id), одна строка
// на вид (items_house_stock_uq). Монета — не вещь: в сумках, на складах и в лотах её нет.

const { ITEM_TYPES } = require('../constants/items');
const { INSPIRATION } = require('../constants/inspiration');

const STOCK = INSPIRATION.stockContainer;

/** Монета ли это (GDD §4.4.1): такие вещи живут только в казне. */
function isCoin(typeKey) {
  return ITEM_TYPES[typeKey]?.kind === 'coin';
}

/** Монеты казны: { coin_copper: n, … } (только монеты, без вдохновения). */
async function coins(db, houseId) {
  const { rows } = await db.query(
    "SELECT type_key, quantity FROM items WHERE container_type = $1 AND container_id = $2 AND type_key LIKE 'coin\\_%' ORDER BY type_key",
    [STOCK, houseId]
  );
  return Object.fromEntries(rows.map((r) => [r.type_key, Number(r.quantity)]).filter(([k, n]) => isCoin(k) && n > 0));
}

/** Сколько монет вида coin в казне. */
async function count(db, houseId, coin) {
  const { rows } = await db.query('SELECT quantity FROM items WHERE container_type = $1 AND container_id = $2 AND type_key = $3', [STOCK, houseId, coin]);
  return Number(rows[0]?.quantity || 0);
}

/** Положить n монет (или предметов вдохновения) в казну. */
async function add(db, houseId, typeKey, n) {
  if (!(n > 0)) return;
  await db.query(
    `INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (container_id, type_key) WHERE container_type = '${STOCK}'
     DO UPDATE SET quantity = items.quantity + EXCLUDED.quantity`,
    [typeKey, n, STOCK, houseId]
  );
}

/** Взять n из казны. @returns {boolean} хватило ли (не хватило — ничего не списано) */
async function take(db, houseId, typeKey, n) {
  if (!(n > 0)) return true;
  const { rows: [row] } = await db.query(
    'SELECT id, quantity FROM items WHERE container_type = $1 AND container_id = $2 AND type_key = $3 FOR UPDATE',
    [STOCK, houseId, typeKey]
  );
  if (!row || Number(row.quantity) < n) return false;
  if (Number(row.quantity) === n) await db.query('DELETE FROM items WHERE id = $1', [row.id]);
  else await db.query('UPDATE items SET quantity = quantity - $2 WHERE id = $1', [row.id, n]);
  return true;
}

/** Род слайма (для монет, которые «получил слайм»). */
async function houseOfSlime(db, slimeId) {
  const { rows: [s] } = await db.query('SELECT house_id FROM slimes WHERE id = $1', [slimeId]);
  return s ? Number(s.house_id) : null;
}

module.exports = { isCoin, coins, count, add, take, houseOfSlime, STOCK };
