'use strict';

const crypto = require('crypto');

// Вход через Telegram Login Widget (GDD §13.8, docs/tech/web-client.md §3.3).
// Виджет отдаёт { id, first_name, last_name?, username?, photo_url?, auth_date, hash };
// подпись — HMAC-SHA256 от строки «key=value\n…» (ключи по алфавиту, без hash)
// ключом sha256(BOT_TOKEN). Свежесть — auth_date не старше суток.

const MAX_AGE_SECONDS = 24 * 3600;

/** Подпись данных виджета токеном бота — та же формула, что у Telegram (нужна и тестам). */
function signWidgetData(data, botToken) {
  const checkString = Object.keys(data)
    .filter((k) => k !== 'hash' && data[k] !== undefined && data[k] !== null)
    .sort()
    .map((k) => `${k}=${data[k]}`)
    .join('\n');
  const secret = crypto.createHash('sha256').update(botToken).digest();
  return crypto.createHmac('sha256', secret).update(checkString).digest('hex');
}

/**
 * Проверить данные виджета.
 * @returns {{ ok: true, user: { id, firstName, lastName, username } } | { ok: false, reason: 'bad_data'|'bad_hash'|'expired' }}
 */
function verifyWidgetData(data, botToken, now = new Date()) {
  if (!data || typeof data !== 'object' || !botToken) return { ok: false, reason: 'bad_data' };
  const id = Number(data.id);
  const authDate = Number(data.auth_date);
  if (!Number.isInteger(id) || id <= 0 || !Number.isFinite(authDate) || typeof data.hash !== 'string') {
    return { ok: false, reason: 'bad_data' };
  }
  const expected = signWidgetData(data, botToken);
  const given = Buffer.from(data.hash, 'hex');
  const want = Buffer.from(expected, 'hex');
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return { ok: false, reason: 'bad_hash' };
  if (now.getTime() / 1000 - authDate > MAX_AGE_SECONDS) return { ok: false, reason: 'expired' };
  return {
    ok: true,
    user: { id, firstName: data.first_name || null, lastName: data.last_name || null, username: data.username || null }
  };
}

module.exports = { signWidgetData, verifyWidgetData, MAX_AGE_SECONDS };
