'use strict';

// /admin_manor_hut — для проверки на стенде: у рода выбранного слайма — готовые усадьба и шалаш
// на одной клетке (шалаш клетку не занимает, GDD §3.9.4), слайм встаёт туда. Есть усадьба — шалаш
// ставится на её клетку; нет — роду своя территория без усадьбы или первая ничья вне стартовой
// зоны и усадьба на её свободной проходимой клетке. Повтор — то же место, ничего нового.
// Только свободный и живой слайм. Других родов не трогает.

const land = require('../repositories/land');
const { BUILDINGS, LAND } = require('../constants/buildings');
const { TERRAINS } = require('../constants/terrain');

async function activeManor(db, houseId) {
  const { rows } = await db.query(
    "SELECT * FROM buildings WHERE house_id = $1 AND kind = 'manor' AND status = 'active' AND upgrade_of IS NULL ORDER BY id LIMIT 1",
    [houseId]
  );
  return rows[0] || null;
}

/** Своя территория без усадьбы, иначе первая ничья вне стартовой зоны без построек. */
async function pickTerritory(db, houseId) {
  const { rows: own } = await db.query(
    `SELECT t.* FROM territories t WHERE t.owner_house_id = $1
       AND NOT EXISTS (SELECT 1 FROM buildings b WHERE b.territory_id = t.id AND b.kind = 'manor' AND b.status NOT IN ('ruined', 'cancelled'))
     ORDER BY t.id LIMIT 1 FOR UPDATE`, [houseId]
  );
  if (own[0]) return own[0];
  const { rows } = await db.query(
    `SELECT t.* FROM territories t WHERE t.owner_house_id IS NULL AND NOT t.is_starter_zone
       AND NOT EXISTS (SELECT 1 FROM buildings b WHERE b.territory_id = t.id AND b.status NOT IN ('ruined', 'cancelled'))
     ORDER BY t.id LIMIT 1 FOR UPDATE`
  );
  return rows[0] || null;
}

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
 * @returns {{ ok: true, cell: {q, r}, territory: object, manorId: number, hutId: number, newManor: boolean, newHut: boolean }
 *   | { ok: false, reason: 'no_slime'|'dead'|'busy'|'no_land'|'hut_limit' }}
 */
async function placeManorHut(db, slimeId, now = new Date()) {
  const { rows: [s] } = await db.query('SELECT id, house_id, state, activity FROM slimes WHERE id = $1 FOR UPDATE', [slimeId]);
  if (!s) return { ok: false, reason: 'no_slime' };
  if (s.state === 'dead') return { ok: false, reason: 'dead' };
  if (s.activity) return { ok: false, reason: 'busy' };
  const houseId = Number(s.house_id);

  let manor = await activeManor(db, houseId);
  const newManor = !manor;
  if (!manor) {
    const t = await pickTerritory(db, houseId);
    const cell = t && await freeCell(db, t.id);
    if (!cell) return { ok: false, reason: 'no_land' };
    if (!t.owner_house_id) await land.setOwner(db, t.id, houseId, now);
    const b = await land.createBuilding(db, { territoryId: t.id, q: cell.q, r: cell.r, kind: 'manor', houseId });
    await land.setStatus(db, b.id, 'active', { completedAt: now, durability: BUILDINGS.manor.durability });
    manor = await land.getBuilding(db, b.id);
  }
  const at = { q: Number(manor.q), r: Number(manor.r) };

  const huts = await land.listHouseHuts(db, houseId);
  let hut = huts.find((h) => Number(h.q) === at.q && Number(h.r) === at.r && h.status === 'active');
  const newHut = !hut;
  if (!hut) {
    if (huts.some((h) => Number(h.q) === at.q && Number(h.r) === at.r) || huts.length >= LAND.hutsPerHouse) {
      return { ok: false, reason: 'hut_limit' };
    }
    const b = await land.createBuilding(db, { territoryId: manor.territory_id, q: at.q, r: at.r, kind: 'hut', houseId });
    await land.setStatus(db, b.id, 'active', { completedAt: now, durability: BUILDINGS.hut.durability });
    hut = b;
  }

  await db.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slimeId, at.q, at.r]);
  const territory = await land.getTerritory(db, manor.territory_id);
  return { ok: true, cell: at, territory, manorId: Number(manor.id), hutId: Number(hut.id), newManor, newHut };
}

module.exports = { placeManorHut, activeManor, freeCell };
