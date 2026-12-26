'use strict';

// Перемещение слайма по клеткам (GDD §15.2). Чистые правила: маршрут и время шагов.
// Занятие «move» хранится в slimes.activity: { type: 'move', path: [{q,r}], step, target }.

const { findPath } = require('./pathfind');
const { stepMinutes } = require('./terrain');
const { roadFactor } = require('./roads');
const { SIM_TIME_SCALE } = require('../constants/sim');

const MINUTE_MS = 60 * 1000;

/** Длительность шага на клетку с ландшафтом terrain, в мс (ускорение для dev, множитель сезона и погоды). */
function stepDurationMs(terrain, multiplier = 1) {
  return Math.round((stepMinutes(terrain) * multiplier * MINUTE_MS) / SIM_TIME_SCALE);
}

/**
 * Спланировать путь. Возвращает занятие и длительность первого шага или null, если пути нет.
 * @param {{q,r}} from
 * @param {{q,r}} target
 * @param {(q,r)=>string|null} terrainAt
 * @param {Set<string>|null} [roads] действующие дороги (GDD §3.9.10)
 */
function planMove(from, target, terrainAt, stepMultiplier = 1, roads = null) {
  const route = findPath(from, target, terrainAt, { roads });
  if (!route || route.path.length === 0) return null;
  const first = route.path[0];
  return {
    activity: { type: 'move', path: route.path, step: 0, target, totalMinutes: route.minutes },
    firstStepMs: stepDurationMs(terrainAt(first.q, first.r), stepMultiplier * roadFactor(roads, from, first))
  };
}

/**
 * Применить завершённый шаг: куда слайм пришёл и что дальше.
 * @returns {{position:{q,r}, activity: object|null, nextStepMs: number|null, arrived: boolean}}
 */
function advanceMove(activity, terrainAt, stepMultiplier = 1, roads = null) {
  const position = activity.path[activity.step];
  const nextIndex = activity.step + 1;
  if (nextIndex >= activity.path.length) {
    return { position, activity: null, nextStepMs: null, arrived: true };
  }
  const next = activity.path[nextIndex];
  return {
    position,
    activity: { ...activity, step: nextIndex },
    nextStepMs: stepDurationMs(terrainAt(next.q, next.r), stepMultiplier * roadFactor(roads, position, next)),
    arrived: false
  };
}

/** Оставшееся время пути в минутах игрового времени (для экрана слайма). */
function remainingSteps(activity) {
  return activity.path.length - activity.step;
}

module.exports = { planMove, advanceMove, stepDurationMs, remainingSteps };
