'use strict';

// Ожидание текстового ввода (имя слайма, метки, число, ник…) — в базе, а не в памяти процесса:
// перезапуск бота (выкладка, nodemon) его не теряет (баг 2026-12-08: имя метки «не сохранялось»).
// API как у Map, но асинхронный: set / get / delete. Одно ожидание на игрока — новое заменяет старое.

/**
 * @param {object} database
 * @param {string} kind что ждём (slime_name, waypoint_name, deliver_qty…)
 * @param {number} ttlMs сколько ждать
 */
function pendingInput(database, kind, ttlMs = 5 * 60 * 1000) {
  return {
    /** value — объект (его until, если есть, — срок) или число — срок ожидания (мс). */
    async set(userId, value = {}) {
      const until = typeof value === 'number' ? value : (value?.until || Date.now() + ttlMs);
      await database.query('UPDATE users SET pending_input = $2 WHERE user_id = $1', [userId, JSON.stringify({ kind, data: value, until })]);
    },
    /** Данные ожидания этого вида или null (нет, другое, истекло). */
    async get(userId) {
      const { rows: [u] } = await database.query('SELECT pending_input FROM users WHERE user_id = $1', [userId]);
      const p = u?.pending_input;
      if (!p || p.kind !== kind || Number(p.until) < Date.now()) return null;
      return p.data;
    },
    async delete(userId) {
      await database.query("UPDATE users SET pending_input = NULL WHERE user_id = $1 AND pending_input->>'kind' = $2", [userId, kind]);
    }
  };
}

/** Ждёт ли бот от игрока какого-нибудь ввода (для подсказки на непонятный текст). */
async function anyPending(database, userId) {
  const { rows: [u] } = await database.query('SELECT pending_input FROM users WHERE user_id = $1', [userId]);
  return Boolean(u?.pending_input && Number(u.pending_input.until) >= Date.now());
}

module.exports = { pendingInput, anyPending };
