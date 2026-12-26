'use strict';

// Окрестность клетки для картинки экрана «Карта» (GDD §15.5): клетки, постройки, слаймы в радиусе.
// Выборка по прямоугольнику осевых координат, точный радиус — фильтром hex.distance.

const hex = require('../sim/hex');
const reserves = require('./reserves');
const { pollutionSql } = require('./pollution');

function within(center, radius) {
  return (row) => hex.distance(center, row) <= radius;
}

/** Прямоугольник осевых координат вокруг ($1, $2) с полушириной $3; prefix — алиас таблицы. */
function box(prefix = '') {
  return `${prefix}q BETWEEN $1::int - $3::int AND $1::int + $3::int AND ${prefix}r BETWEEN $2::int - $3::int AND $2::int + $3::int`;
}

/** Клетки с территорией, стартовой зоной и регионом; spoiled и pollution — следы переработки (GDD §3.9.9). */
async function listCellsAround(db, q, r, radius) {
  const { rows } = await db.query(
    `SELECT c.q, c.r, c.terrain, c.territory_id, c.spoiled, ${pollutionSql('c')} AS pollution,
            t.name_ru AS territory_ru, t.name_en AS territory_en, t.is_starter_zone,
            g.key AS region_key,
            EXISTS (SELECT 1 FROM buildings b WHERE b.q = c.q AND b.r = c.r AND b.kind = 'town_hall'
                     AND b.upgrade_of IS NULL AND b.status IN ('active', 'neglected')) AS is_town
       FROM cells c
       LEFT JOIN territories t ON t.id = c.territory_id
       LEFT JOIN districts d ON d.id = t.district_id
       LEFT JOIN regions g ON g.id = d.region_id
      WHERE ${box('c.')}
      ORDER BY c.r, c.q`,
    [q, r, radius]
  );
  return rows.filter(within({ q, r }, radius));
}

/** Постройки (кроме разрушенных и отменённых) с состоянием — для размера ратуши. */
async function listBuildingsAround(db, q, r, radius) {
  const { rows } = await db.query(
    `SELECT id, territory_id, q, r, kind, status, upgrade_of, state, house_id
       FROM buildings
      WHERE ${box()} AND status NOT IN ('ruined', 'cancelled')
      ORDER BY (upgrade_of IS NOT NULL), id`,
    [q, r, radius]
  );
  return rows.filter(within({ q, r }, radius));
}

/** Слаймы с родом и меткой «преступник». */
async function listSlimesAround(db, q, r, radius) {
  const { rows } = await db.query(
    `SELECT s.id, s.q, s.r, s.house_id, s.temperament, (o.slime_id IS NOT NULL) AS outlaw
       FROM slimes s
       LEFT JOIN outlaws o ON o.slime_id = s.id AND o.until > now()
      WHERE ${box('s.')}
      ORDER BY s.id`,
    [q, r, radius]
  );
  return rows.filter(within({ q, r }, radius));
}

/** Запасы, ландшафты и живые боссы территорий: { [territoryId]: { reserves, counts, bosses } }. */
async function territoriesInfo(db, territoryIds) {
  const out = {};
  for (const id of [...new Set(territoryIds.filter((x) => x != null))]) {
    out[id] = {
      reserves: await reserves.listReserves(db, id),
      counts: await reserves.terrainCounts(db, id),
      bosses: await reserves.listAliveBosses(db, id)
    };
  }
  return out;
}

module.exports = { listCellsAround, listBuildingsAround, listSlimesAround, territoriesInfo };
