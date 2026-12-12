'use strict';

// Отметка активности игрока (GDD §13.4): users.last_active_at — чистый источник DAU и удержания.
// Пишется только из апдейтов самого игрока (кнопка, команда, текст), не чаще раза в минуту;
// АФК, воркер и массовые обновления её не трогают.

const players = require('../repositories/players');

function lastActiveMiddleware({ database }) {
  return async (ctx, next) => {
    if (ctx.from && !ctx.from.is_bot && database.isEnabled?.() !== false) {
      try {
        await players.touchActive(database, ctx.from.id);
      } catch (err) {
        // Отметка не важнее ответа игроку.
      }
    }
    return next();
  };
}

module.exports = { lastActiveMiddleware };
