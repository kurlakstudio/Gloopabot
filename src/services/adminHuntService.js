'use strict';

// Для проверки на стенде (баг 2026-12-12: Задира в самоиграйке искал зверя по кругу на выбитой
// дичи, и «Скрытность» за ночь выросла 0 → 64).
// /admin_temperament <характер> — выбранному слайму характер самоиграйки (GDD §3.5.7).
// /admin_game_out [off] — территории выбранного слайма: дичь выбита и проснулся «Вожак стаи»,
//   как при настоящем истощении (GDD §3.6.1); off — дичь снова полная, живой вожак снят.

const reserves = require('../repositories/reserves');
const worldSim = require('../sim/world');
const { GAME } = require('../constants/world');
const { TEMPERAMENT_KEYS } = require('../constants/autoplay');

/** Аргумент /admin_temperament: ключ характера. @returns {string|null} */
function parseTemperament(arg) {
  const a = String(arg || '').trim().toLowerCase();
  return TEMPERAMENT_KEYS.includes(a) ? a : null;
}

/** Аргумент /admin_game_out: пусто — выбить, «off» — вернуть. @returns {'out'|'off'|null} */
function parseGameOut(arg) {
  const a = String(arg || '').trim().toLowerCase();
  if (!a) return 'out';
  return a === 'off' ? 'off' : null;
}

/** @returns {{ ok: true, already: boolean } | { ok: false, reason: 'no_slime' }} */
async function setTemperament(db, slimeId, temperament) {
  const { rows } = await db.query('SELECT temperament FROM slimes WHERE id = $1 FOR UPDATE', [slimeId]);
  if (!rows[0]) return { ok: false, reason: 'no_slime' };
  if (rows[0].temperament === temperament) return { ok: true, already: true };
  await db.query('UPDATE slimes SET temperament = $2 WHERE id = $1', [slimeId, temperament]);
  return { ok: true, already: false };
}

/**
 * Дичь на территории выбранного слайма: выбить (+ вожак) или вернуть (− вожак). Повтор — «уже».
 * @returns {{ ok: true, already: boolean, territoryId: number, boss?: string }
 *   | { ok: false, reason: 'no_slime'|'no_game' }}  no_game — на территории нет угодий
 */
async function setGameOut(db, slimeId, mode, now) {
  const { rows } = await db.query(
    `SELECT c.territory_id, t.is_starter_zone FROM slimes s
       JOIN cells c ON c.q = s.q AND c.r = s.r LEFT JOIN territories t ON t.id = c.territory_id
      WHERE s.id = $1`, [slimeId]);
  if (!rows[0]) return { ok: false, reason: 'no_slime' };
  const territoryId = rows[0].territory_id;
  const game = territoryId ? await reserves.lockReserve(db, territoryId, GAME.resource) : null;
  if (!game) return { ok: false, reason: 'no_game' };
  const alive = (await reserves.listAliveBosses(db, territoryId)).find((b) => b.resource === GAME.resource);
  if (mode === 'off') {
    if (game.amount >= game.max && !alive) return { ok: true, already: true, territoryId };
    await reserves.setReserve(db, territoryId, GAME.resource, game.max);
    if (alive) await reserves.markDefeated(db, alive.id, now);
    return { ok: true, already: false, territoryId };
  }
  if (game.amount <= 0 && alive) return { ok: true, already: true, territoryId, boss: alive.boss_key };
  await reserves.setReserve(db, territoryId, GAME.resource, 0, { depletedAt: now });
  const def = worldSim.raidBossFor(GAME.resource, rows[0].is_starter_zone);
  const bossKey = rows[0].is_starter_zone ? `${def.key}_young` : def.key;
  if (!alive) await reserves.spawnBoss(db, { territoryId, resource: GAME.resource, bossKey, hp: def.hp, at: now });
  return { ok: true, already: false, territoryId, boss: alive ? alive.boss_key : bossKey };
}

module.exports = { parseTemperament, parseGameOut, setTemperament, setGameOut };
