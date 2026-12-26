'use strict';

// Добывающие постройки и смотритель усадьбы (GDD §3.9.4, §3.14.3). Чистые правила.

const { EXTRACTION, STEWARD } = require('../constants/jobs');
const { BUILDINGS } = require('../constants/buildings');
const { GATHERABLES } = require('../constants/gathering');
const { GAME } = require('../constants/world');
const { successChance } = require('./gathering');

/** Качество по таблице [[качество, доля], …]: один бросок. */
function rollQuality(rng, table) {
  const x = rng.next();
  let acc = 0;
  for (const [quality, p] of table) {
    acc += p;
    if (x < acc) return quality;
  }
  return table[table.length - 1][0];
}

/**
 * Круг работника добывающей постройки: одна попытка, шанс — как у ручной добычи, k — доля круга
 * (переутомление), fail — прибавка к провалу от дефицита запаса; удача — единица на грейд выше природного (90 % 🟢 / 9 % 🔵 / 1 % 🔴).
 * @returns {{ success: boolean, quality: number|null }}
 */
function rollExtraction(rng, practice, k = 1, fail = 0) {
  const chance = Math.max(0.05, successChance(Number(practice) || 0) - fail) * k; // fail — дефицит запаса (§3.6.1)
  if (rng.next() >= chance) return { success: false, quality: null };
  return { success: true, quality: rollQuality(rng, EXTRACTION.quality) };
}

/** Шанс медной монеты смотрителя за круг: 10 % + 2,5 п. п. за 100 практики «Управления», до 35 %. */
function stewardCoinChance(practice) {
  return Math.min(STEWARD.max, STEWARD.base + (Number(practice) || 0) * STEWARD.perPractice);
}

/** Ландшафты, где ставится постройка вида kind: добывающая — где её ресурс, фермерская — свои; пусто — любые. */
function terrainsFor(kind) {
  if (BUILDINGS[kind]?.terrains) return BUILDINGS[kind].terrains;
  const res = BUILDINGS[kind]?.extract?.resource;
  if (!res) return [];
  return res === GAME.resource ? GAME.terrains : GATHERABLES[res].terrains;
}

/** Можно ли поставить постройку вида kind на ландшафте terrain. */
function fitsTerrain(kind, terrain) {
  const terrains = terrainsFor(kind);
  return !terrains.length || terrains.includes(terrain);
}

module.exports = { rollQuality, rollExtraction, stewardCoinChance, terrainsFor, fitsTerrain };
