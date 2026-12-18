'use strict';

// Прямой обмен (GDD §6.1; техдизайн слоя 6, §6): сделка и вещи у системы (эскроу).

const { INSPIRATION } = require('../constants/inspiration');

const SIDE_CONTAINER = { a: 'trade_a', b: 'trade_b' };

async function createTrade(db, { aSlimeId, bSlimeId, remote }) {
  const { rows } = await db.query(
    'INSERT INTO trades (a_slime_id, b_slime_id, remote) VALUES ($1, $2, $3) RETURNING *',
    [aSlimeId, bSlimeId, remote]
  );
  return rows[0];
}

async function getTrade(db, tradeId, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM trades WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [tradeId]);
  return rows[0] || null;
}

/** Открытая сделка слайма (у слайма — не больше одной). */
async function openTradeOf(db, slimeId) {
  const { rows } = await db.query(
    "SELECT * FROM trades WHERE status = 'open' AND (a_slime_id = $1 OR b_slime_id = $1) ORDER BY id LIMIT 1",
    [slimeId]
  );
  return rows[0] || null;
}

async function setOk(db, tradeId, { a, b }) {
  await db.query('UPDATE trades SET a_ok = $2, b_ok = $3 WHERE id = $1', [tradeId, a, b]);
}

async function close(db, tradeId, status, at) {
  await db.query('UPDATE trades SET status = $2, closed_at = $3 WHERE id = $1', [tradeId, status, at]);
}

/** Вещи стороны сделки. */
async function listSide(db, tradeId, side) {
  const { rows } = await db.query(
    'SELECT * FROM items WHERE container_type = $1 AND container_id = $2 ORDER BY type_key, id',
    [SIDE_CONTAINER[side], tradeId]
  );
  return rows.map((r) => ({ ...r, quantity: Number(r.quantity) }));
}

/**
 * Переложить quantity из строки предмета в контейнер (часть стопки — копией строки).
 * @returns {number} id строки в новом месте
 */
async function moveItem(db, item, quantity, containerType, containerId) {
  // Одинаковая стопка в новом месте — сливаем (склад, обмен, ящик квеста): тот же вид, качество,
  // класс и мастер; без прочности и особых свойств. «transit» — промежуточный, не сливаем.
  const plain = item.durability == null && (!item.attrs || !Object.keys(item.attrs).length) && !item.equipped_slot;
  if (plain && containerType !== 'transit') {
    const { rows: [dest] } = await db.query(
      `SELECT id FROM items
        WHERE container_type = $1 AND container_id = $2 AND id <> $3 AND type_key = $4 AND quality = $5 AND rarity = $6
          AND maker_slime_id IS NOT DISTINCT FROM $7 AND durability IS NULL AND attrs = '{}'::jsonb AND equipped_slot IS NULL
        ORDER BY id LIMIT 1 FOR UPDATE`,
      [containerType, containerId, item.id, item.type_key, item.quality, item.rarity, item.maker_slime_id]
    );
    if (dest) {
      await db.query('UPDATE items SET quantity = quantity + $2 WHERE id = $1', [dest.id, quantity]);
      if (quantity >= Number(item.quantity)) await db.query('DELETE FROM items WHERE id = $1', [item.id]);
      else await db.query('UPDATE items SET quantity = quantity - $2 WHERE id = $1', [item.id, quantity]);
      return dest.id;
    }
  }
  if (quantity >= Number(item.quantity)) {
    await db.query(
      'UPDATE items SET container_type = $2, container_id = $3, equipped_slot = NULL WHERE id = $1',
      [item.id, containerType, containerId]
    );
    return item.id;
  }
  await db.query('UPDATE items SET quantity = quantity - $2 WHERE id = $1', [item.id, quantity]);
  const { rows } = await db.query(
    `INSERT INTO items (type_key, quantity, quality, rarity, durability, maker_slime_id, maker_name, attrs, container_type, container_id)
     SELECT type_key, $2, quality, rarity, durability, maker_slime_id, maker_name, attrs, $3, $4 FROM items WHERE id = $1
     RETURNING id`,
    [item.id, quantity, containerType, containerId]
  );
  return rows[0].id;
}

/** Строку из эскроу — в инвентарь слайма (стопка сливается с такой же) или в казну рода (вдохновение и монеты, GDD §4.4). */
async function deliver(db, item, { slimeId, houseId }) {
  if (item.type_key.startsWith('inspiration_') || require('./treasury').isCoin(item.type_key)) {
    await db.query(
      `INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (container_id, type_key) WHERE container_type = '${INSPIRATION.stockContainer}'
       DO UPDATE SET quantity = items.quantity + EXCLUDED.quantity`,
      [item.type_key, item.quantity, INSPIRATION.stockContainer, houseId]
    );
    await db.query('DELETE FROM items WHERE id = $1', [item.id]);
    return;
  }
  if (item.durability === null || item.durability === undefined) {
    const { rows } = await db.query(
      `SELECT id FROM items WHERE container_type = 'slime' AND container_id = $1 AND equipped_slot IS NULL
         AND type_key = $2 AND quality = $3 AND rarity = $4 AND maker_slime_id IS NOT DISTINCT FROM $5
         AND durability IS NULL AND attrs = $6::jsonb ORDER BY id LIMIT 1 FOR UPDATE`,
      [slimeId, item.type_key, item.quality, item.rarity, item.maker_slime_id, JSON.stringify(item.attrs || {})]
    );
    if (rows[0]) {
      await db.query('UPDATE items SET quantity = quantity + $2 WHERE id = $1', [rows[0].id, item.quantity]);
      await db.query('DELETE FROM items WHERE id = $1', [item.id]);
      return;
    }
  }
  await db.query("UPDATE items SET container_type = 'slime', container_id = $2 WHERE id = $1", [item.id, slimeId]);
}

module.exports = { SIDE_CONTAINER, createTrade, getTrade, openTradeOf, setOk, close, listSide, moveItem, deliver };
