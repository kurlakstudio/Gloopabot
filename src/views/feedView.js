'use strict';

// Лента уведомлений на сайте (GDD §8.1, §13.8; docs/tech/web-client.md §3.4): те же сообщения,
// что бот шлёт игроку в Telegram, — из очереди outbox, текст собирает тот же renderMessage воркера.
// Сводки, бой, ПК и летопись — как в Telegram (HTML-разметка Telegram: <b>, <i>).

const { translate, normalizeLanguage } = require('../locales');
const { renderMessage, renderFeed } = require('../worker/sender');
const { renderFight } = require('../handlers/fight-view');
const { renderPvp } = require('../handlers/pvp-view');

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;

/** Текст одного сообщения очереди на языке lang — как его собрал бы отправитель. */
function messageText(msg, lang) {
  const p = msg.payload || {};
  try {
    if (msg.kind === 'digest') return p.text || '';
    if (msg.kind === 'feed') return renderFeed(p);
    const t = (key, params) => translate(lang, key, params);
    if (msg.kind === 'pvp' && p.pvp) return `${renderMessage(p, lang)}\n\n${renderPvp(t, p.pvp).text}`;
    if (msg.kind === 'fight' && p.fight) return `${renderMessage(p, lang)}\n\n${renderFight(t, { ...p.fight, name: p.params?.name }).text}`;
    return renderMessage(p, lang);
  } catch (err) {
    return '';
  }
}

/**
 * Последние уведомления игрока: id, время, вид (text | digest | fight | pvp), статус доставки
 * (pending | sent | skipped | failed) и текст. Пропущенные по настройкам (skipped) — тоже: на сайте
 * тихих часов нет. Летопись мира (feed) идёт в группу, не игроку — её тут нет.
 */
async function feedView(db, user, { lang = null, limit = DEFAULT_LIMIT } = {}) {
  const language = normalizeLanguage(lang || user.language);
  const n = Math.max(1, Math.min(MAX_LIMIT, Number(limit) || DEFAULT_LIMIT));
  const { rows } = await db.query(
    `SELECT id, kind, status, payload, created_at, sent_at FROM outbox
      WHERE chat_id = $1 AND kind <> 'feed' ORDER BY id DESC LIMIT $2`,
    [user.user_id, n]
  );
  return {
    lang: language,
    messages: rows.map((m) => ({
      id: Number(m.id), kind: m.kind, status: m.status, at: new Date(m.sent_at || m.created_at).toISOString(),
      slimeId: m.payload?.slimeId ? Number(m.payload.slimeId) : null, text: messageText(m, language)
    }))
  };
}

module.exports = { feedView, messageText, DEFAULT_LIMIT, MAX_LIMIT };
