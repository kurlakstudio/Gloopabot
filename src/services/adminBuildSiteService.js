'use strict';

// /admin_build_site — для проверки указа «🏗 Стройка» на стенде (баг 2026-12-18 «не смог начать дело
// (builder_skill)»): у рода выбранного слайма — стройплощадка «Кожевни» (нужна практика
// «Строительства» ADMIN_SITE_BUILDER) со всеми материалами на площадке, осталось только строить.
// Ставится на свободную проходимую клетку своей территории (нужна земля — /admin_land on), слайм
// встаёт туда. Повтор — та же стройка, материалы долиты до полной, ничего нового. Только свободный
// и живой слайм; других родов не трогает. «Кожевня» сейчас не закладывается игроками (GDD §3.9.4),
// но начатые достраиваются — как у игрока из репорта.

const land = require('../repositories/land');
const buildingSim = require('../sim/building');
const { BUILDINGS } = require('../constants/buildings');
const { TERRAINS } = require('../constants/terrain');

const ADMIN_SITE_KIND = 'tannery';
const ADMIN_SITE_BUILDER = BUILDINGS[ADMIN_SITE_KIND].builder;

async function freeCell(db, territoryId) {
  const { rows } = await db.query('SELECT q, r, terrain FROM cells WHERE territory_id = $1 ORDER BY q, r', [territoryId]);
  for (const c of rows) {
    if (!TERRAINS[c.terrain]?.passable) continue;
    if (await land.cellOccupied(db, c.q, c.r)) continue;
    return { q: Number(c.q), r: Number(c.r) };
  }
  return null;
}

/**
 * @returns {{ ok: true, siteId: number, cell: {q, r}, territory: object, created: boolean }
 *   | { ok: false, reason: 'no_slime'|'dead'|'busy'|'no_land' }}
 */
async function placeFullSite(db, slimeId) {
  const { rows: [s] } = await db.query('SELECT id, house_id, state, activity FROM slimes WHERE id = $1 FOR UPDATE', [slimeId]);
  if (!s) return { ok: false, reason: 'no_slime' };
  if (s.state === 'dead') return { ok: false, reason: 'dead' };
  if (s.activity) return { ok: false, reason: 'busy' };
  const houseId = Number(s.house_id);

  const { rows: [existing] } = await db.query(
    `SELECT b.* FROM buildings b JOIN territories t ON t.id = b.territory_id
      WHERE b.house_id = $1 AND b.kind = $2 AND b.status = 'site' AND t.owner_house_id = $1 ORDER BY b.id LIMIT 1 FOR UPDATE`,
    [houseId, ADMIN_SITE_KIND]
  );
  let site = existing || null;
  if (!site) {
    const { rows: own } = await db.query('SELECT * FROM territories WHERE owner_house_id = $1 ORDER BY id', [houseId]);
    for (const t of own) {
      const cell = await freeCell(db, t.id);
      if (!cell) continue;
      site = await land.createBuilding(db, { territoryId: t.id, q: cell.q, r: cell.r, kind: ADMIN_SITE_KIND, houseId });
      break;
    }
    if (!site) return { ok: false, reason: 'no_land' };
  }
  const need = buildingSim.remainingNeed(ADMIN_SITE_KIND, site.used, await land.siteStock(db, site.id));
  for (const [k, n] of Object.entries(need)) if (n > 0) await land.addSiteStock(db, site.id, k, n);

  const cell = { q: Number(site.q), r: Number(site.r) };
  await db.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slimeId, cell.q, cell.r]);
  const territory = await land.getTerritory(db, site.territory_id);
  return { ok: true, siteId: Number(site.id), cell, territory, created: !existing };
}

module.exports = { placeFullSite, ADMIN_SITE_KIND, ADMIN_SITE_BUILDER };
