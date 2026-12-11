'use strict';

// Земля рода для проверки на стенде (/admin_land): только род вызвавшего админа.
// «off» — как потеря земли без вдохновения (GDD §3.8.1): стройки отменены с возвратом вклада,
// постройки заброшены, земля ничья; плюс род выходит из-под господина. Летопись не пишется.
// «on» — роду ничья территория вне стартовой зоны (без построек).

const land = require('../repositories/land');
const { BUILDINGS } = require('../constants/buildings');

/** @returns {{ territories: number, leftLiege: boolean }} */
async function releaseLand(db, houseId, now) {
  const { rows: owned } = await db.query('SELECT id FROM territories WHERE owner_house_id = $1 ORDER BY id FOR UPDATE', [houseId]);
  const { cancelSite } = require('./landService');
  for (const t of owned) {
    for (const b of await land.listBuildings(db, t.id)) {
      if (b.house_id !== houseId || BUILDINGS[b.kind]?.claimless) continue;
      if (b.status === 'site') await cancelSite(db, b, now);
      else if (b.status !== 'abandoned') await land.setStatus(db, b.id, 'abandoned', { at: now });
    }
    await land.setOwner(db, t.id, null, now);
  }
  const { rowCount } = await db.query('UPDATE houses SET liege_house_id = NULL, tax_rate = 0 WHERE id = $1 AND liege_house_id IS NOT NULL', [houseId]);
  return { territories: owned.length, leftLiege: rowCount > 0 };
}

/**
 * @param {number|null} territoryId — null: первая ничья вне стартовой зоны
 * @returns {{ status: 'already'|'none'|'bad'|'done', territory?: object }}
 */
async function grantLand(db, houseId, territoryId, now) {
  const { rows: mine } = await db.query('SELECT id, name_ru, name_en FROM territories WHERE owner_house_id = $1 ORDER BY id LIMIT 1', [houseId]);
  if (mine.length) return { status: 'already', territory: mine[0] };
  const { rows: [t] } = territoryId
    ? await db.query('SELECT * FROM territories WHERE id = $1 FOR UPDATE', [territoryId])
    : await db.query('SELECT * FROM territories WHERE owner_house_id IS NULL AND NOT is_starter_zone ORDER BY id LIMIT 1 FOR UPDATE');
  if (!t) return { status: territoryId ? 'bad' : 'none' };
  if (t.owner_house_id || t.is_starter_zone) return { status: 'bad' };
  await land.setOwner(db, t.id, houseId, now);
  return { status: 'done', territory: t };
}

module.exports = { releaseLand, grantLand };
