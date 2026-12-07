'use strict';

// Стройка (GDD §3.9.2; техдизайн слоя 7, §4). Чистые правила: сколько ещё нужно, сколько
// вложит строитель за действие, готова ли постройка.

const { BUILDINGS, CONSTRUCTION } = require('../constants/buildings');

/** Сколько ещё нужно снести: cost − вложено − лежит на стройке. stock: { type: n } */
function remainingNeed(kind, used, stock) {
  const out = {};
  for (const [type, n] of Object.entries(BUILDINGS[kind].cost)) {
    const left = n - (used[type] || 0) - (stock[type] || 0);
    if (left > 0) out[type] = left;
  }
  return out;
}

/** Прогресс стройки 0..1: доля вложенного от общего объёма. */
function progress(kind, used) {
  const cost = BUILDINGS[kind].cost;
  const total = Object.values(cost).reduce((s, n) => s + n, 0);
  const done = Object.entries(cost).reduce((s, [type, n]) => s + Math.min(n, used[type] || 0), 0);
  return done / total;
}

/** Сколько единиц вкладывает строитель за одно действие. */
function unitsPerStep(practice) {
  return CONSTRUCTION.baseUnits + Math.floor(Number(practice) * CONSTRUCTION.unitsPerPractice);
}

/**
 * Одно действие строителя: что взять со стройки и новое «вложено».
 * @returns {{ take: {type: n}, used: object, complete: boolean }}
 */
function buildStep(kind, used, stock, practice) {
  const cost = BUILDINGS[kind].cost;
  let units = unitsPerStep(practice);
  const take = {};
  const next = { ...used };
  for (const [type, n] of Object.entries(cost)) {
    if (units <= 0) break;
    const room = n - (next[type] || 0);
    const q = Math.min(room, stock[type] || 0, units);
    if (q > 0) {
      take[type] = q;
      next[type] = (next[type] || 0) + q;
      units -= q;
    }
  }
  return { take, used: next, complete: progress(kind, next) >= 1 };
}

module.exports = { remainingNeed, progress, unitsPerStep, buildStep };
