'use strict';

// Ремесло: качество и класс изделия (GDD §3.13.3; техдизайн слоя 2, §7).

const { RECIPES } = require('../constants/recipes');

const QUALITY = Object.freeze({ min: 1, max: 5, base: 2, perPractice: 1 / 250, spread: 1.5 });
const RARE_CHANCE = 0.01; // необычный класс; усилители — слой 6

/** Хватает ли материалов. @param {Object<string, number>} counts количество по типам */
function missingInputs(recipeKey, counts) {
  const r = RECIPES[recipeKey];
  return Object.entries(r.inputs)
    .filter(([k, n]) => (counts[k] || 0) < n)
    .map(([k, n]) => ({ typeKey: k, need: n, have: counts[k] || 0 }));
}

/** Качество 1–5: растёт с практикой мастера, с разбросом. */
function rollQuality(rng, practice) {
  const mean = QUALITY.base + practice * QUALITY.perPractice;
  const q = Math.round(mean + (rng.next() - 0.5) * QUALITY.spread);
  return Math.max(QUALITY.min, Math.min(QUALITY.max, q));
}

function rollRarity(rng) {
  return rng.next() < RARE_CHANCE ? 2 : 1;
}

/** Рецепты, для которых хватает материалов. */
function craftableRecipes(counts) {
  return Object.keys(RECIPES).filter((k) => missingInputs(k, counts).length === 0);
}

module.exports = { missingInputs, rollQuality, rollRarity, craftableRecipes };
