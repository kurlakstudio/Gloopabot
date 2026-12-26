'use strict';

// Стройка (GDD §3.9.2; техдизайн слоя 7, §4). Чистые правила: сколько ещё нужно, сколько
// вложит строитель за действие, готова ли постройка.

const { BUILDINGS, CONSTRUCTION, LAND, UPKEEP } = require('../constants/buildings');
const { SEAT_KIND } = require('../constants/seats');

/** Ступень усадьбы (GDD §3.9.3a): 1 — усадьба, 2 — замок, 3 — цитадель, 4 — дворец. */
function seatLevel(b) {
  return b.kind === 'manor' ? Number(b.state?.level) || 1 : 1;
}

/** Как постройка называется, выглядит и сколько выдерживает: улучшенная усадьба — замок, цитадель, дворец. */
function shownKind(b) {
  return SEAT_KIND[seatLevel(b)] || b.kind;
}

/** Полная прочность постройки. */
function maxDurability(b) {
  return BUILDINGS[shownKind(b)]?.durability;
}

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

/**
 * Перед закладкой шалаша (GDD §3.9.4): у рода уже строится шалаш или шалашей — предел —
 * сначала спросить, показав шалаши рода. huts — шалаши рода (без развалившихся и отменённых).
 * @returns {{ ask: boolean, sites: object[], atLimit: boolean, here: boolean, canNew: boolean }}
 */
function hutPrompt(huts, cell, max) {
  const sites = huts.filter((h) => h.status === 'site');
  const atLimit = huts.length >= max;
  const here = huts.some((h) => Number(h.q) === Number(cell.q) && Number(h.r) === Number(cell.r));
  return { ask: sites.length > 0 || atLimit, sites, atLimit, here, canNew: !atLimit && !here };
}

/**
 * Цена ремонта (GDD §3.9.5): UPKEEP.repairShare ресурсов стройки × доля потерянной прочности,
 * с округлением вверх. Прочность полная — {}.
 */
function repairCost(kind, durability) {
  const def = BUILDINGS[kind];
  const max = def.durability;
  const dur = durability === null || durability === undefined ? max : Number(durability);
  const lost = Math.max(0, Math.min(max, max - dur));
  if (!lost) return {};
  const out = {};
  for (const [type, n] of Object.entries(def.cost)) {
    const q = Math.ceil((n * UPKEEP.repairShare * lost) / max - 1e-9);
    if (q > 0) out[type] = q;
  }
  return out;
}

/**
 * Что сейчас собирают слаймы на постройке (GDD §3.9.5): в запустении — недельное содержание
 * ('upkeep'), иначе при неполной прочности — ремонт ('repair'). stock — уже сдано { type: n }.
 * @returns {{ phase: 'upkeep'|'repair', total: object, need: object }|null} need — сколько ещё
 */
function restoreNeed(b, stock = {}) {
  const def = BUILDINGS[b.kind];
  if (!def || b.upgrade_of || !['active', 'neglected'].includes(b.status)) return null;
  let phase = null;
  let total = {};
  if (b.status === 'neglected' && def.upkeep) {
    phase = 'upkeep';
    total = def.upkeep;
  } else {
    total = repairCost(shownKind(b), b.durability);
    if (Object.keys(total).length) phase = 'repair';
  }
  if (!phase) return null;
  const need = {};
  for (const [type, n] of Object.entries(total)) {
    const left = n - (stock[type] || 0);
    if (left > 0) need[type] = left;
  }
  return { phase, total, need };
}

/** Сколько построек, кроме усадьбы, помещается на территории (GDD §3.9.1); лимит снят — без предела. */
function buildingLimit(bonus = 0, { limitBuildings, extraBuildings } = LAND) {
  return limitBuildings ? extraBuildings + bonus : Infinity;
}

module.exports = { seatLevel, shownKind, maxDurability, buildingLimit, remainingNeed, progress, unitsPerStep, buildStep, hutPrompt, repairCost, restoreNeed };
