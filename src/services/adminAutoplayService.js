'use strict';

// /admin_stump — для проверки на стенде (баг 2026-12-12): выбранный слайм входит в самоиграйку
// (GDD §3.5.7) и сразу бьётся с пнём, как «Задира». Характер не меняется. Только свободный и
// живой слайм без АФК; повтор, пока бой с пнём в самоиграйке идёт, — ничего не делает.

const players = require('../repositories/players');
const { NEWS_ORDER, newsPayload } = require('./afkService');

// /admin_news [провал] — показать «🗞 Весточку» выбранного слайма прямо сейчас (GDD §3.5.7):
// тот же текст и та же случайная шутка, что шлёт воркер, но без журнала и без очереди сообщений.
const NEWS_KINDS = NEWS_ORDER.map((t) => t.split('.')[1]);
const NEWS_SAMPLE = {
  snore: { monster: 'biter_hare' }, fled: { monster: 'biter_hare' }, sang: { to_name: 'Капля' },
  dropped: { item: 'wood' }, junk: { item: 'boot' }, souvenir: { item: 'souvenir_pebble' }
};

/**
 * @param {string} arg аргумент команды: пусто — «fled», иначе провал из NEWS_KINDS
 * @returns {string|null} провал; null — неверный аргумент
 */
function parseNewsKind(arg) {
  const a = String(arg || '').trim().toLowerCase();
  if (!a) return 'fled';
  return NEWS_KINDS.includes(a) ? a : null;
}

/**
 * Payload Весточки о провале `kind` выбранного слайма (n = 1). Ничего не пишет в базу.
 * @returns {{ ok: true, payload: object } | { ok: false, reason: 'no_slime' }}
 */
async function previewNews(database, slimeId, kind, random = Math.random) {
  const s = await players.getSlime(database, slimeId);
  if (!s) return { ok: false, reason: 'no_slime' };
  return { ok: true, payload: newsPayload(s, { type: `autoplay.${kind}`, params: NEWS_SAMPLE[kind] || {} }, 1, random) };
}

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

module.exports = { startStumpFight, parseNewsKind, previewNews, NEWS_KINDS };
