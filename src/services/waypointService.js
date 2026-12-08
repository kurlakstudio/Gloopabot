'use strict';

// Метки «Идти к…» (GDD §15.5): клетки, где слайм уже был. Функции — в транзакции вызывающего.

const items = require('../repositories/items');
const { WAYPOINTS } = require('../constants/waypoints');

class WaypointError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // need_travel | not_visited | limit | exists | not_found | bad_name
    this.details = details;
  }
}

/** Сколько меток можно: 3 + 1 за 100 практики «Странствия», до 10. */
function limitFor(practice) {
  return Math.min(WAYPOINTS.max, WAYPOINTS.base + Math.floor(Number(practice) * WAYPOINTS.perPractice));
}

/** Метки слайма с адресом клетки. */
async function list(db, slimeId) {
  const { rows } = await db.query(
    `SELECT w.id, w.q, w.r, w.name, c.terrain, t.name_ru, t.name_en FROM slime_waypoints w
       LEFT JOIN cells c ON c.q = w.q AND c.r = w.r LEFT JOIN territories t ON t.id = c.territory_id
      WHERE w.slime_id = $1 ORDER BY w.id`,
    [slimeId]
  );
  return rows;
}

async function get(db, slimeId, id) {
  const { rows } = await db.query('SELECT * FROM slime_waypoints WHERE id = $1 AND slime_id = $2', [id, slimeId]);
  return rows[0] || null;
}

/** Последние клетки, куда слайм приходил (из журнала), без уже отмеченных и текущей. */
async function recentCells(db, slime) {
  const { rows } = await db.query(
    `SELECT q, r, max(id) AS last FROM (
        SELECT id, (params->>'q')::int AS q, (params->>'r')::int AS r FROM journal_entries
         WHERE slime_id = $1 AND type = 'move.arrived') j
      WHERE NOT (q = $2 AND r = $3)
        AND NOT EXISTS (SELECT 1 FROM slime_waypoints w WHERE w.slime_id = $1 AND w.q = j.q AND w.r = j.r)
      GROUP BY q, r ORDER BY last DESC LIMIT $4`,
    [slime.id, slime.q, slime.r, WAYPOINTS.recent]
  );
  const out = [];
  for (const c of rows) {
    const { rows: [info] } = await db.query(
      'SELECT c.terrain, t.name_ru, t.name_en FROM cells c LEFT JOIN territories t ON t.id = c.territory_id WHERE c.q = $1 AND c.r = $2',
      [c.q, c.r]
    );
    out.push({ q: c.q, r: c.r, ...info });
  }
  return out;
}

async function travel(db, slimeId) {
  return items.getSkill(db, slimeId, WAYPOINTS.skill);
}

/** Поставить метку: клетка, где слайм стоит или куда приходил. */
async function add(db, slime, { q, r }) {
  const skill = await travel(db, slime.id);
  if (!skill.mastered_at) throw new WaypointError('need_travel');
  const here = slime.q === q && slime.r === r;
  if (!here) {
    const { rows } = await db.query(
      "SELECT 1 FROM journal_entries WHERE slime_id = $1 AND type = 'move.arrived' AND (params->>'q')::int = $2 AND (params->>'r')::int = $3 LIMIT 1",
      [slime.id, q, r]
    );
    if (!rows.length) throw new WaypointError('not_visited');
  }
  const max = limitFor(skill.practice);
  const { rows: [{ n }] } = await db.query('SELECT count(*)::int AS n FROM slime_waypoints WHERE slime_id = $1', [slime.id]);
  if (n >= max) throw new WaypointError('limit', { max });
  const { rows } = await db.query(
    'INSERT INTO slime_waypoints (slime_id, q, r) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING *', [slime.id, q, r]
  );
  if (!rows.length) throw new WaypointError('exists');
  return rows[0];
}

/** Убрать метку (тоже с освоенным «Странствием»). */
async function remove(db, slime, id) {
  const skill = await travel(db, slime.id);
  if (!skill.mastered_at) throw new WaypointError('need_travel');
  const { rowCount } = await db.query('DELETE FROM slime_waypoints WHERE id = $1 AND slime_id = $2', [id, slime.id]);
  if (!rowCount) throw new WaypointError('not_found');
}

/** Имя метки от игрока: без управляющих символов и лишних пробелов, 1–24 символа; иначе null. */
function normalizeName(text) {
  const name = String(text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return name && [...name].length <= WAYPOINTS.nameMax ? name : null;
}

/** Назвать метку как хочет игрок (тоже с освоенным «Странствием»). */
async function rename(db, slime, id, text) {
  const skill = await travel(db, slime.id);
  if (!skill.mastered_at) throw new WaypointError('need_travel');
  const name = normalizeName(text);
  if (!name) throw new WaypointError('bad_name', { max: WAYPOINTS.nameMax });
  const { rowCount } = await db.query('UPDATE slime_waypoints SET name = $3 WHERE id = $1 AND slime_id = $2', [id, slime.id, name]);
  if (!rowCount) throw new WaypointError('not_found');
  return name;
}

/** Свои постройки и стройки рода — цели «Идти к…». */
async function houseBuildings(db, houseId) {
  const { rows } = await db.query(
    `SELECT b.id, b.kind, b.status, b.q, b.r FROM buildings b
      WHERE b.house_id = $1 AND b.upgrade_of IS NULL AND b.status IN ('active', 'neglected', 'site') ORDER BY b.id`,
    [houseId]
  );
  return rows;
}

module.exports = { WaypointError, limitFor, list, get, recentCells, travel, add, remove, rename, normalizeName, houseBuildings };
