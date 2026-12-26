'use strict';

// Добыча ресурсов (техдизайн слоя 2, §4).

const { GATHERABLES, GATHER_RULES } = require('../constants/gathering');
const equipment = require('./equipment');
const { ITEM_TYPES, FOODS, NATURAL_QUALITY } = require('../constants/items');
const { INVENTORY, RECIPES } = require('../constants/recipes');

/**
 * Что добывается на ландшафте; в городе (клетка ратуши, GDD §3.9.6) — ничего. spoiled — ресурсы,
 * уничтоженные на клетке перерабатывающей постройкой (GDD §3.9.9).
 */
function gatherablesAt(terrain, { town = false, spoiled = null } = {}) {
  if (town) return [];
  return Object.keys(GATHERABLES).filter((k) => GATHERABLES[k].terrains.includes(terrain) && !spoiled?.includes(k));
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

/** Шанс удачи с учётом дефицита (fail — прибавка к провалу, GDD §3.6.1). */
function chanceOf(practice, fail = 0) {
  return Math.max(0.05, successChance(practice) - fail);
}

/**
 * Настоящее время, шанс и причины задержки (GDD §3.6.1) — одно и то же для начала добычи и для
 * кнопки. worldMultiplier — погода; scarce — { time, fail } по запасу территории.
 * @returns {{ minutes, chance, slow: string[] }} slow: tool_broken | no_tool | no_stamina | scarce | weather | poison
 */
function gatherPlan({ resource, equipped, staminaEnough, foodMultiplier = 1, worldMultiplier = 1, scarce = { time: 1, fail: 0 }, practice = 0 }) {
  const { skill, heavy } = GATHERABLES[resource];
  const hasTool = equipment.hasToolFor(equipped, skill);
  const minutes = gatherMinutes({ resource, staminaEnough, hasTool, foodMultiplier })
    * equipment.gatherSpeedMultiplier(equipped, skill) * worldMultiplier * scarce.time;
  const slow = [];
  if (heavy && !hasTool) slow.push(equipment.brokenToolFor(equipped, skill) ? 'tool_broken' : 'no_tool');
  if (heavy && !staminaEnough) slow.push('no_stamina');
  if (scarce.time > 1) slow.push('scarce');
  if (worldMultiplier > 1) slow.push('weather');
  if (foodMultiplier > 1) slow.push('poison');
  return { minutes, chance: chanceOf(practice, scarce.fail), slow };
}

/** Ключи локали причин задержки: у инструмента — свои слова на навык («нет кирки»). */
function slowKeys(resource, slow) {
  return (slow || []).map((r) => `gather.slow_${r}${['no_tool', 'tool_broken'].includes(r) ? `_${GATHERABLES[resource].skill}` : ''}`);
}

/** Бросок исхода добычи. */
/** fail — прибавка к шансу провала от дефицита (GDD §3.6.1). */
function rollGather(rng, practice, fail = 0) {
  const success = rng.next() < chanceOf(practice, fail);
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

/**
 * Сколько штук typeKey ещё влезет в инвентарь (пожелание игрока 2026-12-13: со склада — сколько
 * влезет, а не отказ). 0 — нет места (вес или новый вид без свободной ячейки); Infinity — невесомое.
 */
function inventoryRoom(items, typeKey, limits = INVENTORY) {
  const stacks = new Set(items.map((i) => i.type_key));
  if (!stacks.has(typeKey) && stacks.size >= limits.baseSlots) return 0;
  const w = ITEM_TYPES[typeKey].weight;
  if (!(w > 0)) return Infinity;
  const weight = items.reduce((s, i) => s + ITEM_TYPES[i.type_key].weight * i.quantity, 0);
  return Math.max(0, Math.floor((limits.baseWeightKg - weight + 1e-9) / w));
}

function inventoryLoad(items) {
  return {
    weight: items.reduce((s, i) => s + ITEM_TYPES[i.type_key].weight * i.quantity, 0),
    slots: new Set(items.map((i) => i.type_key)).size
  };
}

/**
 * Качество природных ресурсов по единице (GDD §3.13.3, NATURAL_QUALITY).
 * @returns {{quality:number, quantity:number}[]} стопки по качеству, от худшего
 */
function rollNaturalQuality(rng, quantity) {
  const by = {};
  for (let i = 0; i < quantity; i++) {
    const x = rng.next();
    let acc = 0;
    let q = NATURAL_QUALITY[NATURAL_QUALITY.length - 1][0];
    for (const [quality, p] of NATURAL_QUALITY) {
      acc += p;
      if (x < acc) { q = quality; break; }
    }
    by[q] = (by[q] || 0) + 1;
  }
  return Object.keys(by).map(Number).sort((a, b) => a - b).map((quality) => ({ quality, quantity: by[quality] }));
}

/** Отнять n единиц из стопок по качеству — с худших. @returns {{rest, taken}} */
function splitParts(parts, n) {
  const rest = [];
  const taken = [];
  let left = n;
  for (const p of parts) {
    const t = Math.min(left, p.quantity);
    left -= t;
    if (t) taken.push({ ...p, quantity: t });
    if (p.quantity - t) rest.push({ ...p, quantity: p.quantity - t });
  }
  return { rest, taken };
}

/** Монеты и прочее без качества природным броском не катаем. */
function hasNaturalQuality(typeKey) {
  return ITEM_TYPES[typeKey]?.kind === 'resource' || Boolean(FOODS[typeKey]);
}

/**
 * Есть ли на ландшафте еда (GDD §15.4, §9.2 шаг «Съешь»): добываемое съедобно сырьём (ягоды)
 * или из добываемого здесь готовят еду без мастерской (злаки → лепёшка, грибы, рыба).
 */
function hasFoodAt(terrain) {
  const here = new Set(gatherablesAt(terrain));
  if ([...here].some((k) => FOODS[k] && !FOODS[k].junk)) return true;
  return Object.values(RECIPES).some((r) => r.skill === 'cooking' && !r.station && FOODS[r.output]
    && Object.keys(r.inputs).every((k) => here.has(k)));
}

module.exports = {
  hasFoodAt, gatherablesAt, successChance, gatherMinutes, gatherPlan, slowKeys, rollGather, inventoryFits, inventoryRoom, inventoryLoad, rollNaturalQuality, splitParts, hasNaturalQuality
};
