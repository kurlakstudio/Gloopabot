'use strict';

const { statusOf, activityOf, resolveSlime, unlockedFor, tutorialOf, slimeCore, stoppable } = require('./common');

// Read-модель экрана «🟢 Слайм» (GDD §13.8, docs/tech/web-client.md §3.1): числа и ключи,
// без текста и кнопок. Из неё сайт рисует панель, бот — строку состояния (этап 2).

function brief(slime, now) {
  const s = statusOf(slime, now);
  return { id: slime.id, name: slime.name, emoji: slime.emoji || null, temperament: slime.temperament || null, state: slime.state, afk: Boolean(slime.afk), activityType: slime.activity?.type || null, hp: s.hp, hpMax: s.hpMax };
}

/**
 * Действия экрана слайма: «Стоп» для занятого (бой и гибель не прерываются) — доступны всегда,
 * путь новичка их не скрывает (sim/tutorial.js: безопасность слайма).
 */
function slimeActions(slime) {
  return stoppable(slime) ? [{ name: 'stop' }] : [];
}

/**
 * Экран слайма для игрока user. slimeId — выбранный слайм рода; чужой или несуществующий → свой.
 * @returns {Promise<null | { now, selectedSlimeId, slime, slimes, tutorial, actions }>}
 */
async function slimeView(db, { user, house }, slimeId, now = new Date()) {
  const { slime, slimes } = await resolveSlime(db, { user, house }, slimeId);
  if (!slime) return null;
  return {
    now: now.toISOString(),
    selectedSlimeId: user.selected_slime_id,
    slime: slimeCore(slime, now),
    slimes: slimes.map((s) => brief(s, now)),
    tutorial: tutorialOf(user),
    actions: slimeActions(slime)
  };
}

module.exports = { slimeView, slimeActions, statusOf, activityOf, unlockedFor };
