'use strict';

const crypto = require('crypto');

// Cookie-сессия сайта: httpOnly cookie с подписанным токеном «userId.expires.sig»
// (HMAC-SHA256 секретом WEB_SESSION_SECRET). Без таблицы: сессия живёт TTL, выход — удаление cookie.

const COOKIE = 'gloopa_session';
const TTL_DAYS = 30;

function secret() {
  const s = process.env.WEB_SESSION_SECRET;
  if (!s) throw new Error('[WEB] WEB_SESSION_SECRET не задан — см. .env.example');
  return s;
}

function sign(payload, key) {
  return crypto.createHmac('sha256', key).update(payload).digest('base64url');
}

/** Выдать токен сессии игроку userId. */
function issueToken(userId, { now = new Date(), key = secret() } = {}) {
  const expires = now.getTime() + TTL_DAYS * 86400 * 1000;
  const payload = `${userId}.${expires}`;
  return `${payload}.${sign(payload, key)}`;
}

/** Проверить токен. @returns {number|null} userId */
function readToken(token, { now = new Date(), key = secret() } = {}) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [userId, expires, sig] = parts;
  const want = sign(`${userId}.${expires}`, key);
  const a = Buffer.from(sig);
  const b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (Number(expires) < now.getTime()) return null;
  const id = Number(userId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** Разобрать заголовок Cookie в объект (без зависимостей). */
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    if (name) out[name] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: TTL_DAYS * 86400 * 1000,
    path: '/'
  };
}

/** Поставить cookie сессии в ответ. */
function setSessionCookie(res, userId) {
  res.cookie(COOKIE, issueToken(userId), cookieOptions());
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE, { ...cookieOptions(), maxAge: undefined });
}

/** Middleware: req.userId из cookie (или null). */
function sessionMiddleware(req, res, next) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  req.userId = token ? readToken(token) : null;
  next();
}

/** Middleware: без сессии — 401. */
function requireUser(req, res, next) {
  if (!req.userId) return res.status(401).json({ error: 'unauthorized' });
  return next();
}

module.exports = { COOKIE, TTL_DAYS, issueToken, readToken, parseCookies, setSessionCookie, clearSessionCookie, sessionMiddleware, requireUser };
