'use strict';

// Эффекты надетого снаряжения (GDD §3.13). equipped — список надетых предметов {type_key, durability}.

const { GEAR, GEAR_QUALITY, WEAR, REPAIR } = require('../constants/equipment');

const round2 = (n) => Math.round(n * 100) / 100;
/** Множители качества; без качества — как у ⚪. */
const qualityOf = (quality) => GEAR_QUALITY[quality] || GEAR_QUALITY[1];

/**
 * Что даёт вещь с учётом качества (GDD §3.13.3): урон и броня — числа, gatherSpeed и moveSpeed —
 * множители времени (ускорение растёт с качеством). Инструмент работает одинаково при любом.
 */
function effects(typeKey, quality) {
  const g = GEAR[typeKey];
  const k = qualityOf(quality).power;
  const each = (obj, f) => Object.fromEntries(Object.entries(obj || {}).map(([key, v]) => [key, f(v)]));
  const faster = (m) => 1 - (1 - m) * k;
  return {
    damage: each(g.damage, (n) => round2(n * k)), armor: round2((g.armor || 0) * k), tool: g.tool?.skill || null,
    gatherSpeed: each(g.gatherSpeed, faster), moveSpeed: g.moveSpeed ? faster(g.moveSpeed) : 1,
    props: [...(g.props || [])]
  };
}

/** Множитель прочности: у вещей с боссов она окончательная. */
const durabilityFactor = (typeKey, quality) => (GEAR[typeKey].fixedDurability ? 1 : qualityOf(quality).durability);

/** Прочность новой вещи этого качества; не снаряжение — null. */
function fullDurability(typeKey, quality) {
  return GEAR[typeKey] ? Math.round(GEAR[typeKey].durability * durabilityFactor(typeKey, quality)) : null;
}

/** Есть ли у вещи свойство (GDD §3.13.1), например indestructible. */
function hasProp(typeKey, prop) {
  return Boolean(GEAR[typeKey]?.props?.includes(prop));
}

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

/** Польза вещи одним числом, с учётом качества, — сравнивать вещи одного слота. */
function power(item) {
  const e = effects(item.type_key, item.quality);
  const cut = (m) => (1 - m) * 10;
  return round2(Object.values(e.damage).reduce((s, n) => s + n, 0) + e.armor + (e.tool ? 1 : 0)
    + Object.values(e.gatherSpeed).reduce((s, m) => s + cut(m), 0) + cut(e.moveSpeed));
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
    const best = [...fit].sort((a, b) => power(b) - power(a) || Number(b.durability) - Number(a.durability))[0];
    if (best && (!cur || Number(cur.durability) <= 0 || power(best) > power(cur))) picks.push(best);
  }
  return picks;
}

/** Множитель времени добычи от надетого (например, тростниковая шляпа для собирательства). */
function gatherSpeedMultiplier(equipped, skill) {
  return working(equipped).reduce((m, i) => m * (effects(i.type_key, i.quality).gatherSpeed[skill] || 1), 1);
}

/** Множитель времени шага по карте от надетого (хитиновые черевички — 0,9). */
function moveSpeedMultiplier(equipped) {
  return working(equipped).reduce((m, i) => m * effects(i.type_key, i.quality).moveSpeed, 1);
}

/** Боевые бонусы: урон по действию и броня. */
function combatBonuses(equipped) {
  const damage = { melee: 0, ranged: 0, block: 0 };
  let armor = 0;
  for (const i of working(equipped)) {
    const e = effects(i.type_key, i.quality);
    for (const [a, v] of Object.entries(e.damage)) damage[a] += v;
    armor += e.armor;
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

/** Износ инструмента и одежды сборщика за одну добычу длиной minutes игровых минут (GDD §3.13.1). */
function gatherWear(minutes) {
  return Math.min(WEAR.perUse, Math.round((Number(minutes) / WEAR.gatherMinutes) * 1000) / 1000);
}

/** Максимум без учёта качества: каждая починка снижает его (attrs.max_durability). */
function baseDurability(item) {
  return Number(item.attrs?.max_durability ?? GEAR[item.type_key].durability);
}

/** Текущий максимум прочности: с учётом починок и качества (GDD §3.13.3). */
function maxDurability(item) {
  return Math.round(baseDurability(item) * durabilityFactor(item.type_key, item.quality));
}

/**
 * План починки (GDD §4.2; слой 6b): материал тот же, из чего предмет сделан, количество — по доле
 * недостающей прочности от исходной. null — чинить нечего или предмет не чинится.
 * newMax — новый максимум вещи, newBase — он же без учёта качества (в attrs.max_durability).
 * @returns {{material, cost, skill, newMax, newBase}|null}
 */
function repairPlan(item) {
  const g = GEAR[item.type_key];
  if (!g?.repair) return null;
  const max = maxDurability(item);
  const missing = max - Number(item.durability);
  if (missing <= 0) return null;
  const newBase = Math.max(1, Math.floor(baseDurability(item) * (1 - REPAIR.maxLoss)));
  return {
    material: g.repair.material,
    cost: Math.max(1, Math.ceil((g.repair.full * missing) / fullDurability(item.type_key, item.quality))),
    skill: g.repair.skill,
    newMax: maxDurability({ ...item, attrs: { max_durability: newBase } }),
    newBase
  };
}

module.exports = { hasProp, effects, fullDurability, power, hasToolFor, brokenToolFor, shownDurability, pickBest, gatherSpeedMultiplier, moveSpeedMultiplier, combatBonuses, itemsWornBy, gatherWear, maxDurability, repairPlan };
