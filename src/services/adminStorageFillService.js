'use strict';

// /admin_storage_fill — для проверки на стенде: склад усадьбы рода выбранного слайма забит длинным
// списком стопок (баг игрока 2026-12-16: «нет кнопок действия» — кнопок больше предела Telegram).
// Каждый из ADMIN_FILL_KINDS — по стопке каждого из ADMIN_FILL_QUALITIES качеств, ровно по
// ADMIN_FILL_QTY штук. Повтор — то же (одинаковые стопки сливаются в одну и выставляются заново).
// Другие вещи склада, другие склады и другие роды не трогает. Предел видов склада не проверяется.

const { activeManor } = require('./adminManorHutService');

const ADMIN_FILL_KINDS = Object.freeze(['wood', 'stone', 'clay', 'herbs', 'berries', 'meat', 'mushrooms', 'reed', 'flax', 'wild_grain']);
const ADMIN_FILL_QUALITIES = Object.freeze([1, 2, 3, 4]);
const ADMIN_FILL_QTY = 5;

/**
 * @returns {{ ok: true, manorId: number, filled: number, stacks: number } | { ok: false, reason: 'no_slime'|'no_manor' }}
 *   filled — сколько стопок выставлено, stacks — сколько всего строк на складе
 */
async function fillManorStorage(db, slimeId) {
  const { rows: [s] } = await db.query('SELECT house_id FROM slimes WHERE id = $1', [slimeId]);
  if (!s) return { ok: false, reason: 'no_slime' };
  const manor = await activeManor(db, s.house_id);
  if (!manor) return { ok: false, reason: 'no_manor' };
  const plain = "container_type = 'storage' AND container_id = $1 AND type_key = $2 AND quality = $3 AND durability IS NULL AND attrs = '{}'::jsonb";
  for (const k of ADMIN_FILL_KINDS) {
    for (const q of ADMIN_FILL_QUALITIES) {
      await db.query(`DELETE FROM items WHERE ${plain}`, [manor.id, k, q]);
      await db.query(
        "INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ($2, $4, $3, 'storage', $1)",
        [manor.id, k, q, ADMIN_FILL_QTY]
      );
    }
  }
  const { rows: [c] } = await db.query("SELECT count(*)::int AS n FROM items WHERE container_type = 'storage' AND container_id = $1", [manor.id]);
  return { ok: true, manorId: Number(manor.id), filled: ADMIN_FILL_KINDS.length * ADMIN_FILL_QUALITIES.length, stacks: c.n };
}

module.exports = { fillManorStorage, ADMIN_FILL_KINDS, ADMIN_FILL_QUALITIES, ADMIN_FILL_QTY };
