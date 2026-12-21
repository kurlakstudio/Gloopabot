'use strict';

// /admin_arrive — для проверки на стенде (указ «🏗 Стройка», 2026-12-21: переход на 2 клетки идёт
// ~25 мин реального времени): текущий путь выбранного слайма завершается сразу — слайм на клетке
// цели, событие шага снято, в журнале «пришёл». В АФК и самоиграйке он сразу думает дальше (как
// по приходу шагом). Не в пути — ничего не меняет. Других слаймов (и спутников отряда) не трогает.

const players = require('../repositories/players');
const events = require('../repositories/events');
const world = require('../repositories/world');
const { isAuto } = require('../sim/autoplay');
const { scheduleThink } = require('./afkService');

/**
 * @returns {{ ok: true, cell: {q, r}, from: {q, r}, auto: boolean }
 *   | { ok: false, reason: 'no_slime'|'dead'|'not_moving' }}
 */
async function finishMove(db, slimeId, now = new Date()) {
  const slime = await players.getSlime(db, slimeId, { forUpdate: true });
  if (!slime) return { ok: false, reason: 'no_slime' };
  if (slime.state === 'dead') return { ok: false, reason: 'dead' };
  const a = slime.activity;
  if (!a || a.type !== 'move' || !Array.isArray(a.path) || !a.path.length) return { ok: false, reason: 'not_moving' };
  const end = a.path[a.path.length - 1]; // последняя клетка пути — проходимая цель
  const cell = { q: Number(end.q), r: Number(end.r) };
  await events.cancelEvent(db, slime.activity_event_id);
  await players.updateSlimeState(db, slime.id, { q: cell.q, r: cell.r, activity: null, activityEventId: null });
  const info = await world.getCellInfo(db, cell.q, cell.r);
  await events.addJournalEntry(db, {
    houseId: slime.house_id, slimeId: slime.id, type: 'move.arrived',
    params: { q: cell.q, r: cell.r, territoryId: info?.territory_id || null }
  });
  const auto = isAuto(slime);
  if (auto) await scheduleThink(db, slime.id, now);
  return { ok: true, cell, from: { q: Number(slime.q), r: Number(slime.r) }, auto };
}

module.exports = { finishMove };
