'use strict';

// Read-модель экрана «🎒 Вещи» (GDD §13.8, docs/tech/web-client.md §3.1): сумка, надетое, еда,
// ремесло (рецепты и чего не хватает), склады на клетке, доступные действия. Числа и ключи — без
// текста и кнопок.

const items = require('../repositories/items');
const gathering = require('../sim/gathering');
const needs = require('../sim/needs');
const equipment = require('../sim/equipment');
const crafting = require('../sim/crafting');
const skillsSim = require('../sim/skills');
const houseService = require('../services/houseService');
const landService = require('../services/landService');
const knowledgeService = require('../services/knowledgeService');
const { FOODS } = require('../constants/items');
const { FOOD } = require('../constants/needs');
const { OVERLOAD } = require('../constants/recipes');
const { GEAR } = require('../constants/equipment');
const { GATHER_RULES } = require('../constants/gathering');
const { categoryOf } = require('../sim/itemOrder');
const { RECIPES } = require('../constants/recipes');
const { MASTERY_SUCCESSES } = require('../constants/skills');
const { resolveSlime, unlockedFor, slimeCore, stoppable } = require('./common');

/** Что даёт снаряжение (GDD §3.13.1) числами, с учётом качества (без него — как ⚪: рецепт); текст — gear.bonus_* на клиенте (gearBonus у бота). */
function gearBonusOf(typeKey, quality = 1) {
  if (!GEAR[typeKey]) return null;
  const e = equipment.effects(typeKey, quality);
  const cut = (m) => Math.round((1 - m) * 100);
  const gatherSpeed = Object.fromEntries(Object.entries(e.gatherSpeed).filter(([, m]) => m < 1).map(([skill, m]) => [skill, cut(m)]));
  return { damage: e.damage, armor: e.armor, tool: e.tool, toolSlow: e.tool ? GATHER_RULES.noToolSlowdown : null, gatherSpeed, moveSpeed: cut(e.moveSpeed), props: e.props };
}

function kindOf(it) {
  if (GEAR[it.type_key]) return 'gear';
  if (it.type_key === 'book') return 'book';
  if (FOODS[it.type_key]) return 'food';
  return 'other';
}

/** Стопка или предмет сумки: общие поля, у снаряжения — прочность, бонус и план починки, у книги — attrs. */
function itemOf(it) {
  const out = { id: it.id, typeKey: it.type_key, kind: kindOf(it), category: categoryOf(it.type_key), quantity: Number(it.quantity), quality: it.quality ?? null, makerName: it.maker_name || null, equippedSlot: it.equipped_slot || null };
  if (out.kind === 'gear') {
    const plan = equipment.repairPlan(it);
    Object.assign(out, {
      slot: GEAR[it.type_key].slot, durability: equipment.shownDurability(it.durability), durMax: equipment.maxDurability(it),
      bonus: gearBonusOf(it.type_key, it.quality), repair: plan ? { material: plan.material, cost: plan.cost, skill: plan.skill } : null
    });
  }
  if (out.kind === 'book') out.book = { skill: it.attrs?.skill, milestone: it.attrs?.milestone, author: it.attrs?.author || null, copyist: it.attrs?.copyist || null };
  return out;
}

/**
 * Еда: у каждого вида — лучшая по качеству стопка; можно ли съесть и почему нет
 * (same_food | slots_full | sleeping — GDD §3.5.1–3.5.2). Одна кнопка на вид еды, как у бота.
 */
function foodOf(inv, slime, now) {
  const best = {};
  for (const it of inv) if (FOODS[it.type_key] && (!best[it.type_key] || it.quality > best[it.type_key].quality)) best[it.type_key] = it;
  const asleep = slime.activity?.type === 'sleep';
  return Object.values(best).map((it) => ({
    itemId: it.id, typeKey: it.type_key, quality: it.quality ?? null,
    refusal: asleep ? 'sleeping' : needs.eatRefusal(slime.food_slots, it.type_key, now)
  }));
}

/**
 * Рецепты (GDD §3.13.3): материалы и чего не хватает, нужен ли станок на клетке и знание рода;
 * available — можно начать. Навыки ремесла — практика, предел, освоение (шапки групп у бота).
 */
async function recipesOf(db, slime) {
  const [counts, here, skills, known] = await Promise.all([
    items.countByType(db, slime.id), landService.buildingsHere(db, slime), items.listSkills(db, slime.id), knowledgeService.knownOf(db, slime.house_id)
  ]);
  const knownSet = new Set(known.map((k) => k.knowledge));
  const bySkill = Object.fromEntries(skills.map((s) => [s.skill, s]));
  const recipes = Object.entries(RECIPES).map(([key, r]) => {
    const missing = crafting.missingInputs(key, counts);
    const needsStation = r.station && !here.some((h) => h.usable && h.def.station === r.station) ? r.station : null;
    const needsKnowledge = r.knowledge && !knownSet.has(r.knowledge) ? r.knowledge : null;
    return {
      key, skill: r.skill, output: r.output, quantity: r.quantity || 1, minutes: r.minutes, inputs: { ...r.inputs },
      bonus: gearBonusOf(r.output), // у снаряжения — что даёт (GDD §3.13.1)
      station: r.station || null, knowledge: r.knowledge || null, missing, needsStation, needsKnowledge,
      available: !missing.length && !needsStation && !needsKnowledge
    };
  });
  const skillRows = {};
  for (const skill of new Set(Object.values(RECIPES).map((r) => r.skill))) {
    const s = bySkill[skill];
    skillRows[skill] = { practice: Math.round((s ? s.practice : 0) * 10) / 10, cap: skillsSim.practiceCap(s?.theory || 0), manualSuccesses: s ? Number(s.manual_successes) : 0, masteryMax: MASTERY_SUCCESSES, mastered: Boolean(s?.mastered_at) };
  }
  return { recipes, skills: skillRows };
}

/**
 * Действия экрана «Вещи». Еда — мгновенно, даже в пути (не во сне, не погибшему). Надеть/снять —
 * не в бою и не погибшему (как a:eq/a:uq у бота). Починка и ремесло — занятия: только свободному
 * слайму. Путь новичка: equip, repair, cook — по sim/tutorial.js.
 */
function itemsActions(slime, { inventory, equipped, food, recipes, storages = [] }, unlocked) {
  const actions = [];
  if (stoppable(slime)) actions.push({ name: 'stop' });
  const alive = slime.state !== 'dead';
  if (alive) for (const f of food) if (!f.refusal) actions.push({ name: 'eat', itemId: f.itemId, typeKey: f.typeKey, quality: f.quality });
  const canWear = alive && slime.activity?.type !== 'fight';
  if (canWear && unlocked('equip')) {
    for (const it of inventory) if (it.kind === 'gear') actions.push({ name: 'equip', itemId: it.id, typeKey: it.typeKey, slot: it.slot });
    for (const it of equipped) actions.push({ name: 'unequip', slot: it.slot, itemId: it.id, typeKey: it.typeKey });
    if (storages.length || inventory.some((it) => it.kind === 'gear')) actions.push({ name: 'equip_best' });
    if (equipped.length > 1) actions.push({ name: 'unequip_all' });
  }
  const free = alive && !slime.activity;
  if (free && unlocked('repair')) {
    for (const it of [...inventory, ...equipped]) if (it.repair) actions.push({ name: 'repair', itemId: it.id, typeKey: it.typeKey, material: it.repair.material, cost: it.repair.cost });
  }
  if (free && unlocked('cook')) {
    for (const r of recipes) if (r.available) actions.push({ name: 'craft', recipe: r.key, output: r.output, quantity: r.quantity, minutes: r.minutes });
  }
  return actions;
}

/** Модель «Вещей» для слайма. unlocked(feature) — путь новичка (бот: can(ctx, f)). */
async function itemsModel(db, slime, { now = new Date(), unlocked = () => true } = {}) {
  const [inv, worn, limits, storages, craft] = await Promise.all([
    items.listInventory(db, slime.id), items.listEquipped(db, slime.id), items.inventoryLimits(db, slime.id),
    unlocked('storage') ? houseService.storagesHere(db, slime) : [], recipesOf(db, slime)
  ]);
  const load = gathering.inventoryLoad(inv);
  const inventory = inv.map(itemOf);
  const equipped = worn.map(itemOf);
  const food = foodOf(inv, slime, now);
  return {
    now: now.toISOString(),
    slime: slimeCore(slime, now),
    load: { weight: Math.round(load.weight * 10) / 10, weightMax: limits.baseWeightKg, slots: load.slots, slotsMax: limits.baseSlots, over: load.weight > limits.baseWeightKg + 1e-9 },
    // Числа правил для текста клиента (GDD §3.5.2, §3.13.2) — из констант, не из локали.
    rules: { canEatBelowPct: Math.round(FOOD.canEatBelowStrength * 100), overloadMultiplier: OVERLOAD.stepMultiplier },
    inventory,
    equipped,
    food,
    storages: storages.map((b) => ({ id: b.id, kind: b.kind })),
    recipes: craft.recipes,
    skills: craft.skills,
    actions: itemsActions(slime, { inventory, equipped, food, recipes: craft.recipes, storages }, unlocked)
  };
}

/** Экран «Вещи» для игрока: слайм рода по slimeId (чужой или нет — свой). Рода без слаймов — null. */
async function itemsView(db, { user, house }, slimeId, { now = new Date() } = {}) {
  const { slime } = await resolveSlime(db, { user, house }, slimeId);
  if (!slime) return null;
  return itemsModel(db, slime, { now, unlocked: unlockedFor(user) });
}

module.exports = { itemsView, itemsModel, itemsActions, itemOf, foodOf, recipesOf, gearBonusOf };
