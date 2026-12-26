'use strict';

// /admin_neglect [off] — для проверки на стенде содержания и ремонта (GDD §3.9.5): усадьба рода
// выбранного слайма уходит в запустение, прочность −25 % (как после недели без содержания);
// off — усадьба снова работает, прочность полная. Сданное на содержание и ремонт обнуляется.
// Действует только на усадьбу рода вызвавшего; повтор — «уже».

const land = require('../repositories/land');
const { UPKEEP } = require('../constants/buildings');
const { maxDurability } = require('../sim/building');

/**
 * @param {'on'|'off'} mode
 * @returns {{ ok: true, already: boolean, building: object, durability: number, max: number }
 *   | { ok: false, reason: 'no_slime'|'no_manor' }}
 */
async function setNeglect(db, slimeId, mode) {
  const { rows: [s] } = await db.query('SELECT id, house_id FROM slimes WHERE id = $1', [slimeId]);
  if (!s) return { ok: false, reason: 'no_slime' };
  const { rows: [b] } = await db.query(
    `SELECT * FROM buildings WHERE house_id = $1 AND kind = 'manor' AND status IN ('active', 'neglected') AND upgrade_of IS NULL
      ORDER BY id LIMIT 1 FOR UPDATE`,
    [s.house_id]
  );
  if (!b) return { ok: false, reason: 'no_manor' };
  const max = maxDurability(b);
  const durability = mode === 'off' ? max : max - Math.ceil(max * UPKEEP.neglectLoss);
  const status = mode === 'off' ? 'active' : 'neglected';
  const stock = await land.restoreStock(db, b.id);
  const already = b.status === status && Number(b.durability ?? max) === durability && !Object.keys(stock).length;
  if (!already) {
    await land.setStatus(db, b.id, status, { durability });
    await land.clearRestoreStock(db, b.id);
  }
  return { ok: true, already, building: b, durability, max };
}

module.exports = { setNeglect };
