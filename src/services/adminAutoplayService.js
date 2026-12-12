'use strict';

// /admin_stump — для проверки на стенде (баг 2026-12-12): выбранный слайм входит в самоиграйку
// (GDD §3.5.7) и сразу бьётся с пнём, как «Задира». Характер не меняется. Только свободный и
// живой слайм без АФК; повтор, пока бой с пнём в самоиграйке идёт, — ничего не делает.

const players = require('../repositories/players');

/**
 * @param {object} database пул (query, transaction)
 * @param {object} combat combatService
 * @returns {{ ok: true, already?: true } | { ok: false, reason: 'no_slime'|'dead'|'afk'|'busy' }}
 */
async function startStumpFight(database, combat, slimeId, now) {
  const s = await players.getSlime(database, slimeId);
  if (!s) return { ok: false, reason: 'no_slime' };
  if (s.state === 'dead') return { ok: false, reason: 'dead' };
  if (s.afk) return { ok: false, reason: 'afk' };
  if (s.activity?.type === 'fight' && s.activity.monster === 'stump' && s.autoplay_since) return { ok: true, already: true };
  if (s.activity) return { ok: false, reason: 'busy' };
  await players.setAutoplay(database, s.id, now, { origin: { q: s.q, r: s.r }, next_wander_at: null });
  await combat.startDirectFight(s.id, 'stump', { afk: true, tactic: 'counter' });
  return { ok: true };
}

module.exports = { startStumpFight };
