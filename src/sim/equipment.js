'use strict';

// Эффекты надетого снаряжения (GDD §3.13). equipped — список надетых предметов {type_key, durability}.

const { GEAR, REPAIR } = require('../constants/equipment');

function working(equipped) {
  return (equipped || []).filter((i) => GEAR[i.type_key] && Number(i.durability) > 0);
}

/** Есть ли рабочий инструмент для навыка добычи. */
function hasToolFor(equipped, skill) {
  return working(equipped).some((i) => GEAR[i.type_key].tool?.skill === skill);
}

/** Множитель времени добычи от надетого (например, тростниковая шляпа для собирательства). */
function gatherSpeedMultiplier(equipped, skill) {
  return working(equipped).reduce((m, i) => m * (GEAR[i.type_key].gatherSpeed?.[skill] || 1), 1);
}

/** Множитель времени шага по карте от надетого (хитиновые черевички — 0,9). */
function moveSpeedMultiplier(equipped) {
  return working(equipped).reduce((m, i) => m * (GEAR[i.type_key].moveSpeed || 1), 1);
}

/** Боевые бонусы: урон по действию и броня. */
function combatBonuses(equipped) {
  const damage = { melee: 0, ranged: 0, block: 0 };
  let armor = 0;
  for (const i of working(equipped)) {
    const g = GEAR[i.type_key];
    for (const [a, v] of Object.entries(g.damage || {})) damage[a] += v;
    armor += g.armor || 0;
  }
  return { damage, armor };
}

/** Предметы, которые изнашиваются от занятия: инструмент добычи, боевой набор или обувь в пути. */
function itemsWornBy(equipped, { gatherSkill = null, combat = false, move = false }) {
  return working(equipped).filter((i) => {
    const g = GEAR[i.type_key];
    if (gatherSkill) return g.tool?.skill === gatherSkill || Boolean(g.gatherSpeed?.[gatherSkill]);
    if (combat) return Boolean(g.damage) || Boolean(g.armor);
    if (move) return Boolean(g.moveSpeed);
    return false;
  });
}

/** Текущий максимум прочности: каждая починка снижает его (attrs.max_durability). */
function maxDurability(item) {
  return Number(item.attrs?.max_durability ?? GEAR[item.type_key].durability);
}

/**
 * План починки (GDD §4.2; слой 6b): материал тот же, из чего предмет сделан, количество — по доле
 * недостающей прочности от исходной. null — чинить нечего или предмет не чинится.
 * @returns {{material, cost, skill, newMax}|null}
 */
function repairPlan(item) {
  const g = GEAR[item.type_key];
  if (!g?.repair) return null;
  const max = maxDurability(item);
  const missing = max - Number(item.durability);
  if (missing <= 0) return null;
  return {
    material: g.repair.material,
    cost: Math.max(1, Math.ceil((g.repair.full * missing) / g.durability)),
    skill: g.repair.skill,
    newMax: Math.max(1, Math.floor(max * (1 - REPAIR.maxLoss)))
  };
}

module.exports = { hasToolFor, gatherSpeedMultiplier, moveSpeedMultiplier, combatBonuses, itemsWornBy, maxDurability, repairPlan };
