'use strict';

// Режим для незрячих (GDD §8.4): ctx.accessible — из настройки игрока, для всех экранов.

const players = require('../repositories/players');

function accessibleMiddleware({ database }) {
  return async (ctx, next) => {
    ctx.accessible = false;
    if (ctx.from && database.isEnabled?.() !== false) {
      try {
        const user = await players.getUser(database, ctx.from.id);
        ctx.user = user; // один запрос на апдейт: путь новичка (middlewares/tutorial.js) берёт отсюда
        ctx.accessible = Boolean(user?.accessible);
      } catch (err) {
        // База недоступна — обычный режим; экраны сами скажут, что не готово.
      }
    }
    return next();
  };
}

/** Включить/выключить режим. @returns новое значение */
async function setAccessible(db, userId, on) {
  await db.query('UPDATE users SET accessible = $2, accessible_offered = true WHERE user_id = $1', [userId, on]);
  return on;
}

module.exports = { accessibleMiddleware, setAccessible };
