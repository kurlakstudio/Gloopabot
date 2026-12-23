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

/** Надет ли сломанный инструмент навыка (прочность 0 — не действует). */
function brokenToolFor(equipped, skill) {
  return (equipped || []).some((i) => GEAR[i.type_key]?.tool?.skill === skill && Number(i.durability) <= 0);
}

/** Прочность для показа: 0 — только у сломанного, целого меньше единицы не бывает. */
function shownDurability(durability) {
  if (durability == null) return null;
  return Number(durability) <= 0 ? 0 : Math.max(1, Math.round(Number(durability)));
}

/** Польза вещи одним числом — сравнивать вещи одного слота. Качество пока ни на что не влияет. */
function power(typeKey) {
  const g = GEAR[typeKey];
  const cut = (m) => (1 - m) * 10;
  return Object.values(g.damage || {}).reduce((s, n) => s + n, 0) + (g.armor || 0) + (g.tool ? 1 : 0)
    + Object.values(g.gatherSpeed || {}).reduce((s, m) => s + cut(m), 0) + (g.moveSpeed ? cut(g.moveSpeed) : 0);
}

/**
 * Что надеть, чтобы было лучше (GDD §3.13.1): по слоту — самая полезная целая вещь, при равной
 * пользе — целее. Надетая рабочая вещь меняется только на более полезную. Инструмент — под работу
 * на клетке (toolSkill), иначе того же навыка, что надет.
 * @param {object[]} options вещи сумки и складов: { type_key, durability, … }
 * @returns {object[]} вещи из options, по одной на слот
 */
function pickBest(equipped, options, toolSkill = null) {
  const picks = [];
  const bySlot = {};
  for (const it of options) if (GEAR[it.type_key] && Number(it.durability) > 0) (bySlot[GEAR[it.type_key].slot] ||= []).push(it);
  for (const [slot, list] of Object.entries(bySlot)) {
    let cur = (equipped || []).find((i) => GEAR[i.type_key]?.slot === slot) || null;
    let fit = list;
    if (slot === 'tool') {
      const skillOf = (i) => GEAR[i.type_key].tool?.skill;
      const wanted = [toolSkill, cur && skillOf(cur)].find((s) => s && [...list, ...(cur ? [cur] : [])].some((i) => skillOf(i) === s && Number(i.durability) > 0));
      if (wanted) {
        fit = list.filter((i) => skillOf(i) === wanted);
        if (cur && skillOf(cur) !== wanted) cur = null;
      }
    }
    const best = [...fit].sort((a, b) => power(b.type_key) - power(a.type_key) || Number(b.durability) - Number(a.durability))[0];
    if (best && (!cur || Number(cur.durability) <= 0 || power(best.type_key) > power(cur.type_key))) picks.push(best);
  }
  return picks;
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

module.exports = { hasToolFor, brokenToolFor, shownDurability, pickBest, gatherSpeedMultiplier, moveSpeedMultiplier, combatBonuses, itemsWornBy, maxDurability, repairPlan };
