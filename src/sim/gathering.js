'use strict';

// Добыча ресурсов (техдизайн слоя 2, §4).

const { GATHERABLES, GATHER_RULES } = require('../constants/gathering');
const { ITEM_TYPES } = require('../constants/items');
const { INVENTORY } = require('../constants/recipes');

/** Ресурсы, которые можно добыть на ландшафте. */
function gatherablesAt(terrain) {
  return Object.keys(GATHERABLES).filter((k) => GATHERABLES[k].terrains.includes(terrain));
}

function successChance(practice) {
  return Math.min(GATHER_RULES.maxSuccess, GATHER_RULES.baseSuccess + practice * GATHER_RULES.successPerPractice);
}

/**
 * Длительность добычи в игровых минутах.
 * @param {{resource, staminaEnough:boolean, hasTool:boolean, foodMultiplier:number}} p
 */
function gatherMinutes({ resource, staminaEnough, hasTool = false, foodMultiplier = 1 }) {
  const g = GATHERABLES[resource];
  let minutes = g.minutes * foodMultiplier;
  if (g.heavy && !staminaEnough) minutes *= GATHER_RULES.noStaminaSlowdown;
  if (g.heavy && !hasTool) minutes *= GATHER_RULES.noToolSlowdown;
  return minutes;
}

/** Бросок исхода добычи. */
/** fail — прибавка к шансу провала от дефицита (GDD §3.6.1). */
function rollGather(rng, practice, fail = 0) {
  const success = rng.next() < Math.max(0.05, successChance(practice) - fail);
  if (!success) return { success: false, quantity: 0 };
  const bonus = rng.next() < practice * GATHER_RULES.bonusYieldPerPractice ? 1 : 0;
  return { success: true, quantity: 1 + bonus };
}

/**
 * Поместится ли quantity предметов typeKey в инвентарь.
 * @param {{type_key, quantity}[]} items текущий инвентарь (стопки)
 */
function inventoryFits(items, typeKey, quantity, limits = INVENTORY) {
  const weight = items.reduce((s, i) => s + ITEM_TYPES[i.type_key].weight * i.quantity, 0);
  if (weight + ITEM_TYPES[typeKey].weight * quantity > limits.baseWeightKg + 1e-9) return 'too_heavy';
  const stacks = new Set(items.map((i) => i.type_key));
  if (!stacks.has(typeKey) && stacks.size >= limits.baseSlots) return 'no_slots';
  return null;
}

function inventoryLoad(items) {
  return {
    weight: items.reduce((s, i) => s + ITEM_TYPES[i.type_key].weight * i.quantity, 0),
    slots: new Set(items.map((i) => i.type_key)).size
  };
}

module.exports = { gatherablesAt, successChance, gatherMinutes, rollGather, inventoryFits, inventoryLoad };
