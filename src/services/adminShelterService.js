'use strict';

// Убежище и гибель для проверки воскрешения на стенде (GDD §3.3):
// - /admin_shelter — роду выбранного слайма готовые усадьба и шалаш (как /admin_manor_hut), слайм
//   заселяется в шалаш (его убежище); повтор — то же убежище. /admin_shelter off — у выбранного
//   слайма убежища нет (запись о заселении снята, постройки стоят).
// - /admin_die — выбранный живой слайм гибнет как от зверя (обычный штраф), воскрешение — через
//   минуту реального времени. Действует только на выбранного слайма вызвавшего.

const adminManorHut = require('./adminManorHutService');
const houseService = require('./houseService');

const DIE_REVIVE_MS = 60 * 1000;

/**
 * @returns {{ ok: true, cell: {q, r}, territory: object, already: boolean }
 *   | { ok: false, reason: 'no_slime'|'dead'|'busy'|'no_land'|'hut_limit'|'capacity' }}
 */
async function settleShelter(db, slimeId, now = new Date()) {
  const r = await adminManorHut.placeManorHut(db, slimeId, now);
  if (!r.ok) return r;
  const cur = await houseService.shelterOf(db, slimeId);
  const already = Number(cur?.building_id) === r.hutId;
  if (!already) {
    const { rows: [slime] } = await db.query('SELECT id, house_id, q, r FROM slimes WHERE id = $1', [slimeId]);
    try {
      await houseService.settleHome(db, slime, r.hutId, now);
    } catch (e) {
      if (e instanceof houseService.HouseError && e.code === 'capacity') return { ok: false, reason: 'capacity' };
      throw e;
    }
  }
  return { ok: true, cell: r.cell, territory: r.territory, already };
}

/** @returns {{ ok: true, removed: boolean }} */
async function clearShelter(db, slimeId) {
  const { rowCount } = await db.query('DELETE FROM shelters WHERE slime_id = $1', [slimeId]);
  return { ok: true, removed: rowCount > 0 };
}

/**
 * @returns {{ ok: true, reviveAt: Date, lost: Array } | { ok: false, reason: 'no_slime'|'dead' }}
 */
async function killSlime(db, combat, slimeId, now = new Date()) {
  const { rows: [slime] } = await db.query('SELECT * FROM slimes WHERE id = $1 FOR UPDATE', [slimeId]);
  if (!slime) return { ok: false, reason: 'no_slime' };
  if (slime.state === 'dead') return { ok: false, reason: 'dead' };
  const reviveAt = new Date(now.getTime() + DIE_REVIVE_MS);
  const monster = slime.activity?.monster || 'slug_beetle';
  const { lost } = await combat.die(db, slime, { now, monster, reviveAt });
  return { ok: true, reviveAt, lost };
}

module.exports = { settleShelter, clearShelter, killSlime, DIE_REVIVE_MS };
