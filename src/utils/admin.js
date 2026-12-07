'use strict';

/** Админ ли (ADMIN_IDS — Telegram ID через запятую, как в Farm-tg). */
function isAdmin(userId) {
  return String(process.env.ADMIN_IDS || '').split(',').map((s) => s.trim()).filter(Boolean).includes(String(userId));
}

module.exports = { isAdmin };
