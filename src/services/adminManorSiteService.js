'use strict';

// /admin_manor_site — для проверки указа «🏗 Стройка» на стенде (баг 2026-12-21 «указы по
// строительству игнорируют усадьбы вне территории страны»): роду выбранного слайма — стройка
// усадьбы со всеми материалами на ближайшей к слайму ничьей территории вне стартовой зоны (без
// чужих построек), не дальше DECREES.maxCells. Слайм остаётся на месте — дойти должен по указу.
// Нужна своя земля (страна, /admin_land on). Повтор — та же стройка, материалы долиты, ничего
// нового. Других родов не трогает.

const land = require('../repositories/land');
const buildingSim = require('../sim/building');
const hex = require('../sim/hex');
const { DECREES } = require('../constants/decrees');
const { TERRAINS } = require('../constants/terrain');

/** Ближайшая к from свободная проходимая клетка ничьей территории без построек. */
async function freeCellNear(db, from) {
  const { rows } = await db.query(
    `SELECT c.q, c.r, c.terrain, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE t.owner_house_id IS NULL AND NOT t.is_starter_zone
        AND NOT EXISTS (SELECT 1 FROM buildings b WHERE b.territory_id = t.id AND b.status NOT IN ('ruined', 'cancelled'))
        AND (abs(c.q - $1) + abs(c.r - $2) + abs(c.q - $1 + c.r - $2)) / 2 <= $3`,
    [from.q, from.r, DECREES.maxCells]
  );
  const list = rows.map((c) => ({ ...c, q: Number(c.q), r: Number(c.r), territory_id: Number(c.territory_id) }))
    .filter((c) => TERRAINS[c.terrain]?.passable)
    .sort((a, b) => hex.distance(a, from) - hex.distance(b, from) || a.q - b.q || a.r - b.r);
  for (const c of list) if (!(await land.cellOccupied(db, c.q, c.r))) return c;
  return null;
}

/**
 * @returns {{ ok: true, siteId: number, cell: {q, r}, distance: number, territory: object, created: boolean }
 *   | { ok: false, reason: 'no_slime'|'dead'|'no_realm'|'no_land' }}
 */
async function placeManorSite(db, slimeId) {
  const { rows: [s] } = await db.query('SELECT id, house_id, state, q, r FROM slimes WHERE id = $1', [slimeId]);
  if (!s) return { ok: false, reason: 'no_slime' };
  if (s.state === 'dead') return { ok: false, reason: 'dead' };
  const houseId = Number(s.house_id);
  const from = { q: Number(s.q), r: Number(s.r) };
  const { rows: own } = await db.query('SELECT id FROM territories WHERE owner_house_id = $1 LIMIT 1', [houseId]);
  if (!own.length) return { ok: false, reason: 'no_realm' };

  const { rows: [existing] } = await db.query(
    `SELECT b.* FROM buildings b JOIN territories t ON t.id = b.territory_id
      WHERE b.house_id = $1 AND b.kind = 'manor' AND b.status = 'site' AND t.owner_house_id IS NULL ORDER BY b.id LIMIT 1 FOR UPDATE`,
    [houseId]
  );
  let site = existing || null;
  if (!site) {
    const cell = await freeCellNear(db, from);
    if (!cell) return { ok: false, reason: 'no_land' };
    site = await land.createBuilding(db, { territoryId: cell.territory_id, q: cell.q, r: cell.r, kind: 'manor', houseId });
  }
  const need = buildingSim.remainingNeed('manor', site.used, await land.siteStock(db, site.id));
  for (const [k, n] of Object.entries(need)) if (n > 0) await land.addSiteStock(db, site.id, k, n);

  const cell = { q: Number(site.q), r: Number(site.r) };
  const territory = await land.getTerritory(db, site.territory_id);
  return { ok: true, siteId: Number(site.id), cell, distance: hex.distance(cell, from), territory, created: !existing };
}

module.exports = { placeManorSite };
