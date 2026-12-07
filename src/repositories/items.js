'use strict';

// Предметы и навыки слайма. Предмет — строка (GDD §13.4.2); стопка — одинаковые
// тип + качество + класс + мастер в одном контейнере.

const SLIME = 'slime';

async function listInventory(db, slimeId) {
  const { rows } = await db.query(
    `SELECT * FROM items WHERE container_type = $1 AND container_id = $2 AND equipped_slot IS NULL
      ORDER BY type_key, quality DESC, id`,
    [SLIME, slimeId]
  );
  return rows.map((r) => ({ ...r, quantity: Number(r.quantity) }));
}

/** Добавить в инвентарь, сложив в существующую стопку. */
async function addToInventory(db, slimeId, { typeKey, quantity, quality = 3, rarity = 1, makerSlimeId = null, makerName = null }) {
  const { rows } = await db.query(
    `UPDATE items SET quantity = quantity + $7
      WHERE id = (
        SELECT id FROM items
         WHERE container_type = $1 AND container_id = $2 AND equipped_slot IS NULL
           AND type_key = $3 AND quality = $4 AND rarity = $5
           AND maker_slime_id IS NOT DISTINCT FROM $6
         ORDER BY id LIMIT 1 FOR UPDATE)
      RETURNING id`,
    [SLIME, slimeId, typeKey, quality, rarity, makerSlimeId, quantity]
  );
  if (rows[0]) return rows[0].id;
  const ins = await db.query(
    `INSERT INTO items (type_key, quantity, quality, rarity, maker_slime_id, maker_name, container_type, container_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [typeKey, quantity, quality, rarity, makerSlimeId, makerName, SLIME, slimeId]
  );
  return ins.rows[0].id;
}

/**
 * Забрать quantity предметов типа typeKey (с худшего качества).
 * @returns {boolean} хватило ли
 */
async function takeFromInventory(db, slimeId, typeKey, quantity) {
  const { rows } = await db.query(
    `SELECT id, quantity FROM items
      WHERE container_type = $1 AND container_id = $2 AND equipped_slot IS NULL AND type_key = $3
      ORDER BY quality, id FOR UPDATE`,
    [SLIME, slimeId, typeKey]
  );
  const total = rows.reduce((s, r) => s + Number(r.quantity), 0);
  if (total < quantity) return false;
  let left = quantity;
  for (const r of rows) {
    if (left <= 0) break;
    const q = Number(r.quantity);
    if (q <= left) {
      await db.query('DELETE FROM items WHERE id = $1', [r.id]);
      left -= q;
    } else {
      await db.query('UPDATE items SET quantity = quantity - $2 WHERE id = $1', [r.id, left]);
      left = 0;
    }
  }
  return true;
}

/** Забрать один предмет конкретной стопки (съесть, выбросить). @returns {object|null} */
async function takeOneById(db, slimeId, itemId) {
  const { rows } = await db.query(
    `SELECT * FROM items WHERE id = $1 AND container_type = $2 AND container_id = $3 FOR UPDATE`,
    [itemId, SLIME, slimeId]
  );
  const item = rows[0];
  if (!item) return null;
  if (Number(item.quantity) > 1) await db.query('UPDATE items SET quantity = quantity - 1 WHERE id = $1', [itemId]);
  else await db.query('DELETE FROM items WHERE id = $1', [itemId]);
  return item;
}

async function countByType(db, slimeId) {
  const { rows } = await db.query(
    `SELECT type_key, SUM(quantity)::int AS quantity FROM items
      WHERE container_type = $1 AND container_id = $2 AND equipped_slot IS NULL GROUP BY type_key`,
    [SLIME, slimeId]
  );
  return Object.fromEntries(rows.map((r) => [r.type_key, r.quantity]));
}

async function getSkill(db, slimeId, skill) {
  const { rows } = await db.query('SELECT * FROM slime_skills WHERE slime_id = $1 AND skill = $2', [slimeId, skill]);
  return rows[0]
    ? { ...rows[0], practice: Number(rows[0].practice) }
    : { slime_id: slimeId, skill, practice: 0, manual_successes: 0, mastered_at: null };
}

async function saveSkill(db, slimeId, skill, { practice, manual_successes, mastered_at }, now) {
  await db.query(
    `INSERT INTO slime_skills (slime_id, skill, practice, manual_successes, mastered_at, last_used_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (slime_id, skill) DO UPDATE
       SET practice = EXCLUDED.practice, manual_successes = EXCLUDED.manual_successes,
           mastered_at = EXCLUDED.mastered_at, last_used_at = EXCLUDED.last_used_at`,
    [slimeId, skill, practice, manual_successes, mastered_at, now]
  );
}

async function listSkills(db, slimeId) {
  const { rows } = await db.query('SELECT * FROM slime_skills WHERE slime_id = $1 ORDER BY skill', [slimeId]);
  return rows.map((r) => ({ ...r, practice: Number(r.practice) }));
}

module.exports = {
  listInventory, addToInventory, takeFromInventory, takeOneById, countByType,
  getSkill, saveSkill, listSkills
};
