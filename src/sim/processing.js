'use strict';

// Перерабатывающие постройки (GDD §3.9.9). Чистые правила.

const { QUALITY_CAP } = require('../constants/items');
const { BUILDINGS } = require('../constants/buildings');
const { RECIPES } = require('../constants/recipes');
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

/**
 * Что постройка перерабатывает сейчас: у кузницы и ткацкой — рецепт, выбранный хозяином (state.product), иначе первый.
 * @returns {{ inputs, output, recipe: string|null, choices: string[], byInputQuality: boolean }|null}
 */
function processOf(b) {
  const def = BUILDINGS[b.kind]?.process;
  if (!def) return null;
  if (!def.recipes) return { inputs: def.inputs, output: def.output, recipe: null, choices: [], byInputQuality: Boolean(def.byInputQuality) };
  const recipe = def.recipes.includes(b.state?.product) ? b.state.product : def.recipes[0];
  return { inputs: RECIPES[recipe].inputs, output: RECIPES[recipe].output, recipe, choices: [...def.recipes], byInputQuality: false };
}

/**
 * Сколько продукции выходит из сырья по качеству (монетный двор): среднее по видам сырья, округлённое, не меньше 1.
 * @param {Object<string, {quality: number, quantity: number}[]>} taken списанное по видам
 */
function yieldByQuality(taken) {
  const perKind = Object.values(taken).map((parts) => parts.reduce((s, p) => s + p.quality * p.quantity, 0) / parts.reduce((s, p) => s + p.quantity, 0));
  return Math.max(1, Math.round(perKind.reduce((s, x) => s + x, 0) / perKind.length));
}

/** Какой ресурс клетки погубит постройка: случайный из ещё живых; нечего губить — null. */
function pickSpoiled(random, terrain, spoiled = []) {
  const alive = gathering.gatherablesAt(terrain, { spoiled });
  return alive.length ? alive[Math.min(alive.length - 1, Math.floor(random() * alive.length))] : null;
}

module.exports = { processOf, yieldByQuality, rollProcessing, pickSpoiled };
