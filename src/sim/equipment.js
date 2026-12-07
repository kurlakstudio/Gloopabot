'use strict';

// Эффекты надетого снаряжения (GDD §3.13). equipped — список надетых предметов {type_key, durability}.

const { GEAR } = require('../constants/equipment');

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

/** Боевые бонусы: урон по действию и броня. */
function combatBonuses(equipped) {
  const damage = { melee: 0, ranged: 0, defense: 0 };
  let armor = 0;
  for (const i of working(equipped)) {
    const g = GEAR[i.type_key];
    for (const [a, v] of Object.entries(g.damage || {})) damage[a] += v;
    armor += g.armor || 0;
  }
  return { damage, armor };
}

/** Предметы, которые изнашиваются от занятия: инструмент добычи или боевой набор. */
function itemsWornBy(equipped, { gatherSkill = null, combat = false }) {
  return working(equipped).filter((i) => {
    const g = GEAR[i.type_key];
    if (gatherSkill) return g.tool?.skill === gatherSkill || Boolean(g.gatherSpeed?.[gatherSkill]);
    if (combat) return Boolean(g.damage) || Boolean(g.armor);
    return false;
  });
}

module.exports = { hasToolFor, gatherSpeedMultiplier, combatBonuses, itemsWornBy };
