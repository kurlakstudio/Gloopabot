'use strict';

// Мощёные дороги (GDD §3.9.10): весь SQL таблицы roads.

const { edgeOf, edgeKey } = require('../sim/roads');

const keyOf = (row) => edgeKey({ q: row.aq, r: row.ar }, { q: row.bq, r: row.br });
const toSet = (rows) => new Set(rows.map(keyOf));

/** Действующие дороги мира — множество ключей рёбер для поиска пути. */
async function activeRoads(db) {
  const { rows } = await db.query("SELECT aq, ar, bq, br FROM roads WHERE status = 'active'");
  return toSet(rows);
}

/** Действующие дороги, выходящие из клетки, — для времени одного шага. */
async function activeRoadsAt(db, { q, r }) {
  const { rows } = await db.query(
    "SELECT aq, ar, bq, br FROM roads WHERE status = 'active' AND ((aq = $1 AND ar = $2) OR (bq = $1 AND br = $2))", [q, r]
  );
  return toSet(rows);
}

/** Дороги (и разрушенные), у которых хотя бы один конец в квадрате вокруг клетки. */
async function listAround(db, q, r, radius) {
  const { rows } = await db.query(
    `SELECT * FROM roads
      WHERE (aq BETWEEN $1::int - $3::int AND $1::int + $3::int AND ar BETWEEN $2::int - $3::int AND $2::int + $3::int)
         OR (bq BETWEEN $1::int - $3::int AND $1::int + $3::int AND br BETWEEN $2::int - $3::int AND $2::int + $3::int)
      ORDER BY id`,
    [q, r, radius]
  );
  return rows;
}

/** Слаймы, которые сейчас мостят дорогу, вокруг клетки: где стоит, куда мостит, чей. */
async function listBuildersAround(db, q, r, radius) {
  const { rows } = await db.query(
    `SELECT id, q, r, house_id, activity->>'dir' AS dir FROM slimes
      WHERE q BETWEEN $1::int - $3::int AND $1::int + $3::int AND r BETWEEN $2::int - $3::int AND $2::int + $3::int
        AND state <> 'dead' AND activity->>'type' = 'road' AND activity->>'op' = 'build'
      ORDER BY id`,
    [q, r, radius]
  );
  return rows;
}

async function getRoad(db, a, b, { forUpdate = false } = {}) {
  const e = edgeOf(a, b);
  const { rows } = await db.query(
    `SELECT * FROM roads WHERE aq = $1 AND ar = $2 AND bq = $3 AND br = $4${forUpdate ? ' FOR UPDATE' : ''}`, [e.aq, e.ar, e.bq, e.br]
  );
  return rows[0] || null;
}

/** Новая дорога; null — такая уже есть. */
async function createRoad(db, a, b, houseId) {
  const e = edgeOf(a, b);
  const { rows } = await db.query(
    'INSERT INTO roads (aq, ar, bq, br, house_id) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING *', [e.aq, e.ar, e.bq, e.br, houseId]
  );
  return rows[0] || null;
}

async function setStatus(db, id, status) {
  await db.query('UPDATE roads SET status = $2 WHERE id = $1', [id, status]);
}

async function setHouse(db, id, houseId) {
  await db.query('UPDATE roads SET house_id = $2 WHERE id = $1', [id, houseId]);
}

/** Действующие дороги с хозяевами земли на концах — для недельного содержания. */
async function listForUpkeep(db) {
  const { rows } = await db.query(
    `SELECT rd.*, ca.territory_id AS a_territory_id, ta.owner_house_id AS a_owner, tb.owner_house_id AS b_owner
       FROM roads rd
       LEFT JOIN cells ca ON ca.q = rd.aq AND ca.r = rd.ar
       LEFT JOIN territories ta ON ta.id = ca.territory_id
       LEFT JOIN cells cb ON cb.q = rd.bq AND cb.r = rd.br
       LEFT JOIN territories tb ON tb.id = cb.territory_id
      WHERE rd.status = 'active' ORDER BY rd.id FOR UPDATE OF rd`
  );
  return rows;
}

/** Сколько действующих дорог содержит род. */
async function countOfHouse(db, houseId) {
  const { rows: [r] } = await db.query("SELECT count(*)::int AS n FROM roads WHERE house_id = $1 AND status = 'active'", [houseId]);
  return r.n;
}

/** Клетка и её соседи: ландшафт и хозяин земли. */
async function cellsWithOwners(db, { q, r }) {
  const { rows } = await db.query(
    `SELECT c.q, c.r, c.terrain, t.owner_house_id FROM cells c LEFT JOIN territories t ON t.id = c.territory_id
      WHERE c.q BETWEEN $1::int - 1 AND $1::int + 1 AND c.r BETWEEN $2::int - 1 AND $2::int + 1`, [q, r]
  );
  return rows;
}

/** Роды живых слаймов на клетке. */
async function housesAt(db, { q, r }) {
  const { rows } = await db.query("SELECT DISTINCT house_id FROM slimes WHERE q = $1 AND r = $2 AND state <> 'dead'", [q, r]);
  return rows.map((x) => x.house_id);
}

module.exports = {
  activeRoads, activeRoadsAt, listAround, listBuildersAround, getRoad, createRoad, setStatus, setHouse, listForUpkeep, countOfHouse, cellsWithOwners, housesAt
};
