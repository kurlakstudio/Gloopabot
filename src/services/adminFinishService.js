'use strict';

// /admin_finish — для проверки на стенде (указ «🐉 Боссы», 2026-12-21: дубина делается 10 мин, кожаный
// доспех — 20 мин реального времени): текущее занятие выбранного слайма (ремесло, сбор, стройка, сон…)
// заканчивается сразу — его событие окончания переносится на «сейчас», и воркер доводит занятие как
// обычно (итог, практика, в АФК — думать дальше). Путь — /admin_arrive; бой и гибель не трогает.
// Свободный слайм — ничего не меняет; других слаймов не трогает. Повтор — то же.

const players = require('../repositories/players');

const NOT_FINISHABLE = new Set(['move', 'fight', 'dead']);

/**
 * @returns {{ ok: true, type: string } | { ok: false, reason: 'no_slime'|'idle'|'move'|'fight'|'dead' }}
 */
async function finishActivity(db, slimeId, now = new Date()) {
  const slime = await players.getSlime(db, slimeId, { forUpdate: true });
  if (!slime) return { ok: false, reason: 'no_slime' };
  const type = slime.activity?.type;
  if (!type || !slime.activity_event_id) return { ok: false, reason: 'idle' };
  if (NOT_FINISHABLE.has(type)) return { ok: false, reason: type };
  await db.query("UPDATE scheduled_events SET due_at = LEAST(due_at, $2) WHERE id = $1 AND status = 'pending'", [slime.activity_event_id, now]);
  return { ok: true, type };
}

module.exports = { finishActivity };
