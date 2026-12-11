'use strict';

// /admin_starter — для проверки на стенде: выбранный слайм встаёт в центр стартовой зоны
// (там видны «🌾 Выйти из стартовой зоны» и строка выхода на «🏰 Земле», GDD §15.5).
// Только свободный и живой слайм: занятого не трогаем, чтобы не рвать его дело. Повтор — то же место.

const world = require('../repositories/world');

/** @returns {{ ok: true, cell: {q, r} } | { ok: false, reason: 'busy'|'dead'|'no_slime' }} */
async function moveToStarter(db, slimeId) {
  const { rows } = await db.query('SELECT id, state, activity FROM slimes WHERE id = $1 FOR UPDATE', [slimeId]);
  const s = rows[0];
  if (!s) return { ok: false, reason: 'no_slime' };
  if (s.state === 'dead') return { ok: false, reason: 'dead' };
  if (s.activity) return { ok: false, reason: 'busy' };
  const cell = await world.getSpawnCell(db);
  await db.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slimeId, cell.q, cell.r]);
  return { ok: true, cell };
}

module.exports = { moveToStarter };
