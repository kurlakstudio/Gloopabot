'use strict';

// Перерабатывающие постройки (GDD §3.9.9). Чистые правила.

const { QUALITY_CAP } = require('../constants/items');
const gathering = require('./gathering');
const crafting = require('./crafting');

/**
 * Круг работника: одна попытка. Шанс — как у ручной добычи, k — доля круга (переутомление);
 * качество — как у ремесла, от практики. Неудача сырьё не тратит.
 * @returns {{ success: boolean, quality: number|null }}
 */
function rollProcessing(rng, practice, k = 1) {
  const p = Number(practice) || 0;
  if (rng.next() >= gathering.successChance(p) * k) return { success: false, quality: null };
  return { success: true, quality: Math.min(QUALITY_CAP, crafting.rollQuality(rng, p)) };
}

/** Какой ресурс клетки погубит постройка: случайный из ещё живых; нечего губить — null. */
function pickSpoiled(random, terrain, spoiled = []) {
  const alive = gathering.gatherablesAt(terrain, { spoiled });
  return alive.length ? alive[Math.min(alive.length - 1, Math.floor(random() * alive.length))] : null;
}

module.exports = { rollProcessing, pickSpoiled };
