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

/**
 * /admin_free_cell [ландшафт] — выбранный слайм встаёт на свободную (без построек и строек) проходимую
 * клетку своей территории, если задан ландшафт — только такого: проверить «🏗 Заложить постройку»
 * (пожелание 2027-01-02). Уже стоит на подходящей — не двигается. Только свободный и живой слайм.
 * @returns {{ ok: true, cell: {q, r, terrain}, already: boolean }
 *   | { ok: false, reason: 'busy'|'dead'|'no_slime'|'no_land'|'no_cell' }}
 */
async function moveToFreeOwnCell(db, slimeId, terrain = null) {
  const land = require('../repositories/land');
  const { rows: [s] } = await db.query('SELECT id, q, r, state, activity, house_id FROM slimes WHERE id = $1 FOR UPDATE', [slimeId]);
  if (!s) return { ok: false, reason: 'no_slime' };
  if (s.state === 'dead') return { ok: false, reason: 'dead' };
  if (s.activity) return { ok: false, reason: 'busy' };
  const { rows: cells } = await db.query(
    `SELECT c.q, c.r, c.terrain FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE t.owner_house_id = $3 AND NOT t.is_starter_zone
      ORDER BY (abs(c.q - $1) + abs(c.r - $2) + abs(c.q - $1 + c.r - $2)) / 2, c.q, c.r`,
    [s.q, s.r, s.house_id]
  );
  if (!cells.length) return { ok: false, reason: 'no_land' };
  for (const c of cells) {
    if (!TERRAINS[c.terrain]?.passable || (terrain && c.terrain !== terrain)) continue;
    if (await land.cellOccupied(db, c.q, c.r)) continue;
    const cell = { q: Number(c.q), r: Number(c.r), terrain: c.terrain };
    const already = cell.q === Number(s.q) && cell.r === Number(s.r);
    if (!already) await db.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slimeId, cell.q, cell.r]);
    return { ok: true, cell, already };
  }
  return { ok: false, reason: 'no_cell' };
}

module.exports = { moveToTerrain, moveToFreeOwnCell, terrainKeys };
