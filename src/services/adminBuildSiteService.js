'use strict';

// /admin_build_site — для проверки указа «🏗 Стройка» на стенде (баг 2026-12-18 «не смог начать дело
// (builder_skill)»): у рода выбранного слайма — стройплощадка «Кожевни» (нужна практика
// «Строительства» ADMIN_SITE_BUILDER) со всеми материалами на площадке, осталось только строить.
// Ставится на свободную проходимую клетку своей территории (нужна земля — /admin_land on), слайм
// встаёт туда. Повтор — та же стройка, материалы долиты до полной, ничего нового. Только свободный
// и живой слайм; других родов не трогает. «Кожевня» сейчас не закладывается игроками (GDD §3.9.4),
// но начатые достраиваются — как у игрока из репорта.
//
// /admin_build_site gather (баг игрока 2026-12-29 «по 1 камню добывают и носят на стройку»): та же
// стройка, но на площадке нет того, что добывается на земле страны (дерево — роща, камень — холм),
// остальное долито; у рода — указ «🏗 Стройка» без платы из казны (уже есть — не меняется, другой —
// заменяется). Слайм встаёт на стройку, дальше в АФК или самоиграйке видно, сколько он добывает за ходку.

const land = require('../repositories/land');
const buildingSim = require('../sim/building');
const { BUILDINGS } = require('../constants/buildings');
const { TERRAINS } = require('../constants/terrain');
const { GATHERABLES } = require('../constants/gathering');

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
 * @param {{ gather?: boolean, now?: Date }} opts gather — без добываемого на земле страны, с указом «🏗 Стройка»
 * @returns {{ ok: true, siteId: number, cell: {q, r}, territory: object, created: boolean, missing: string[] }
 *   | { ok: false, reason: 'no_slime'|'dead'|'busy'|'no_land'|'no_gather' }}
 */
async function placeFullSite(db, slimeId, { gather = false, now = new Date() } = {}) {
  const { rows: [s] } = await db.query('SELECT id, house_id, state, activity FROM slimes WHERE id = $1 FOR UPDATE', [slimeId]);
  if (!s) return { ok: false, reason: 'no_slime' };
  if (s.state === 'dead') return { ok: false, reason: 'dead' };
  if (s.activity) return { ok: false, reason: 'busy' };
  const houseId = Number(s.house_id);
  // Что из материалов стройки добывается на земле страны — этого на площадке не будет.
  let missing = [];
  if (gather) {
    const decreeService = require('./decreeService');
    const terrains = new Set((await decreeService.realmCells(db, houseId)).map((c) => c.terrain));
    missing = Object.keys(BUILDINGS[ADMIN_SITE_KIND].cost).filter((k) => GATHERABLES[k]?.terrains.some((t) => terrains.has(t)));
    if (!terrains.size) return { ok: false, reason: 'no_land' };
    if (!missing.length) return { ok: false, reason: 'no_gather' };
  }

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
  for (const [k, n] of Object.entries(need)) if (n > 0 && !missing.includes(k)) await land.addSiteStock(db, site.id, k, n);
  if (missing.length) {
    const stock = await land.siteStock(db, site.id);
    const take = Object.fromEntries(missing.filter((k) => stock[k] > 0).map((k) => [k, stock[k]]));
    if (Object.keys(take).length) await land.takeSiteStock(db, site.id, take);
    await buildDecree(db, houseId, now);
  }

  const cell = { q: Number(site.q), r: Number(site.r) };
  await db.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slimeId, cell.q, cell.r]);
  const territory = await land.getTerritory(db, site.territory_id);
  return { ok: true, siteId: Number(site.id), cell, territory, created: !existing, missing };
}

/** Указ «🏗 Стройка» роду без платы (уже он — ничего не меняется), сутки оплачены. */
async function buildDecree(db, houseId, now) {
  const decreeService = require('./decreeService');
  if ((await decreeService.getDecree(db, houseId))?.kind === 'build') return;
  await db.query(
    "UPDATE houses SET decree_kind = 'build', decree_at = $2, decree_changed_at = $2, decree_q = NULL, decree_r = NULL WHERE id = $1",
    [houseId, now]
  );
  await decreeService.scheduleUpkeep(db, houseId, now);
}

/** Аргументы: '' — со всеми материалами, 'gather' — без добываемого; иначе null (подсказка). */
function parseBuildSiteArgs(match) {
  const a = String(match || '').trim().toLowerCase();
  if (!a) return { gather: false };
  if (a === 'gather') return { gather: true };
  return null;
}

module.exports = { placeFullSite, parseBuildSiteArgs, ADMIN_SITE_KIND, ADMIN_SITE_BUILDER };
