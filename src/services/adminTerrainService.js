'use strict';

// /admin_terrain <ландшафт> — для проверки на стенде: выбранный слайм встаёт на ближайшую клетку
// этого ландшафта (например, холм — проверить добычу горного дела в «🔨 Делах»).
// Только свободный и живой слайм: занятого не трогаем. Уже стоит на таком ландшафте — не двигается.

const { TERRAINS } = require('../constants/terrain');

/** Проходимые ландшафты — куда можно поставить слайма. */
function terrainKeys() {
  return Object.keys(TERRAINS).filter((k) => TERRAINS[k].passable);
}

/**
 * @returns {{ ok: true, cell: {q, r}, already: boolean }
 *   | { ok: false, reason: 'busy'|'dead'|'no_slime'|'none' }}
 */
async function moveToTerrain(db, slimeId, terrain) {
  const { rows } = await db.query('SELECT id, q, r, state, activity FROM slimes WHERE id = $1 FOR UPDATE', [slimeId]);
  const s = rows[0];
  if (!s) return { ok: false, reason: 'no_slime' };
  if (s.state === 'dead') return { ok: false, reason: 'dead' };
  if (s.activity) return { ok: false, reason: 'busy' };
  const { rows: cells } = await db.query(
    `SELECT q, r FROM cells WHERE terrain = $3
      ORDER BY (abs(q - $1) + abs(r - $2) + abs(q - $1 + r - $2)) / 2, q, r LIMIT 1`,
    [s.q, s.r, terrain]
  );
  const cell = cells[0];
  if (!cell) return { ok: false, reason: 'none' };
  const already = Number(cell.q) === Number(s.q) && Number(cell.r) === Number(s.r);
  if (!already) await db.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slimeId, cell.q, cell.r]);
  return { ok: true, cell: { q: Number(cell.q), r: Number(cell.r) }, already };
}

module.exports = { moveToTerrain, terrainKeys };
