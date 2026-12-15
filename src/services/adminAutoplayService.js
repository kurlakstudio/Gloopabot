'use strict';

// /admin_stump — для проверки на стенде (баг 2026-12-12): выбранный слайм входит в самоиграйку
// (GDD §3.5.7) и сразу бьётся с пнём, как «Задира». Характер не меняется. Только свободный и
// живой слайм без АФК; повтор, пока бой с пнём в самоиграйке идёт, — ничего не делает.

const players = require('../repositories/players');
const { NEWS_ORDER, newsPayload, scheduleThink, inspirationActive } = require('./afkService');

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

/**
 * /admin_serenade — выбранный слайм сразу поёт серенаду слайму чужого рода на своей клетке, как
 * «Менестрель» (GDD §3.5.7): сообщение адресату и практика «Поручений» певцу (GDD §5.2).
 * Без лимитов «раз в 3 ч / раз в сутки» и без смены характера; каждый вызов — одна серенада.
 * reverse (`/admin_serenade me`) — наоборот: чужой слайм поёт выбранному, сообщение получает админ
 * (увидеть варианты текста серенады, пожелание игрока 2026-12-13); practice — у выбранного не меняется.
 * @param {object} afk afkService (sing)
 * @returns {{ ok: true, to: string, practice: number } | { ok: false, reason: 'no_slime'|'dead'|'no_audience' }}
 */
async function serenade(database, afk, slimeId, now, { reverse = false } = {}) {
  const s = await players.getSlime(database, slimeId);
  if (!s) return { ok: false, reason: 'no_slime' };
  if (s.state === 'dead') return { ok: false, reason: 'dead' };
  const { rows: [to] } = await database.query(
    "SELECT id, name FROM slimes WHERE house_id <> $1 AND state <> 'dead' AND q = $2 AND r = $3 ORDER BY id LIMIT 1",
    [s.house_id, s.q, s.r]
  );
  if (!to) return { ok: false, reason: 'no_audience' };
  if (reverse) await afk.sing(await players.getSlime(database, Number(to.id)), s.id, now);
  else await afk.sing(s, Number(to.id), now);
  const { rows: [sk] } = await database.query("SELECT practice FROM slime_skills WHERE slime_id = $1 AND skill = 'questing'", [s.id]);
  return { ok: true, to: to.name, practice: Math.floor(Number(sk?.practice || 0)) };
}

/** Аргумент /admin_serenade: пусто — выбранный поёт; me — поют выбранному; иначе null (подсказка). */
function parseSerenadeArgs(arg) {
  const a = String(arg || '').trim().toLowerCase();
  if (!a) return { reverse: false };
  return a === 'me' ? { reverse: true } : null;
}

/** Аргумент /admin_autoplay: пусто — 'on', off — 'off', иначе null (подсказка). */
function parseAutoplayArgs(arg) {
  const a = String(arg || '').trim().toLowerCase();
  if (!a) return 'on';
  return a === 'off' ? 'off' : null;
}

/**
 * /admin_autoplay [off] — выбранный слайм сразу входит в самоиграйку (GDD §3.5.7), как после часа
 * простоя, без ожидания воркера; off — самоиграйка выкл. (как ручное действие). Только этот слайм;
 * повтор — «уже». Проверить отметку «🌀» в переключателе слаймов (GDD §8.6 п. 4).
 * @returns {{ ok: true, already?: true } | { ok: false, reason: 'no_slime'|'dead'|'afk'|'busy'|'no_inspiration' }}
 */
async function toggleAutoplay(database, slimeId, mode, now) {
  const s = await players.getSlime(database, slimeId);
  if (!s) return { ok: false, reason: 'no_slime' };
  if (mode === 'off') {
    if (!s.autoplay_since) return { ok: true, already: true };
    await players.setAutoplay(database, s.id, null);
    return { ok: true };
  }
  if (s.autoplay_since) return { ok: true, already: true };
  if (s.state === 'dead') return { ok: false, reason: 'dead' };
  if (s.afk) return { ok: false, reason: 'afk' };
  if (s.activity) return { ok: false, reason: 'busy' };
  if (!inspirationActive(s, now)) return { ok: false, reason: 'no_inspiration' };
  await database.transaction(async (db) => {
    await players.setAutoplay(db, s.id, now, { origin: { q: s.q, r: s.r }, next_wander_at: null });
    await scheduleThink(db, s.id, now);
  });
  return { ok: true };
}

module.exports = { toggleAutoplay, parseAutoplayArgs, startStumpFight, serenade, parseSerenadeArgs, parseNewsKind, previewNews, NEWS_KINDS };
