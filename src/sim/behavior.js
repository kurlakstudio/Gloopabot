'use strict';

// Поведение слайма в АФК (GDD §3.5; техдизайн слоя 3, §7). Чистая функция выбора следующего
// занятия: реакции → сон → еда → сценарий. Исполняют решение готовые сервисы (движение,
// занятия, бой) — у АФК нет своих правил добычи и боя, только выбор.

const { SETTLEMENT } = require('../constants/settlement');
const needs = require('./needs');
const gathering = require('./gathering');
const crafting = require('./crafting');
const combatSim = require('./combat');
const hex = require('./hex');
const worldSim = require('./world');
const { bedAction } = require('./bed');
const bellSim = require('./bell');
const { AFK, LIMITS, DEFAULT_REACTIONS, BAD_FOOD } = require('../constants/afk');
const { GATHERABLES } = require('../constants/gathering');
const { RECIPES, INVENTORY } = require('../constants/recipes');
const { FOODS } = require('../constants/items');
const { GEAR } = require('../constants/equipment');
const equipment = require('./equipment');
const { MILESTONES } = require('../constants/skills');
const { GAME } = require('../constants/world');
const { DECREES } = require('../constants/decrees');

const GATHER_SKILLS = new Set(Object.values(GATHERABLES).map((g) => g.skill));
const CRAFT_SKILLS = new Set(Object.values(RECIPES).map((r) => r.skill));

/** Поведение по умолчанию: без сценариев, с базовыми реакциями. */
/** Шаги, которые освобождают сумку. */
const UNLOAD_STEPS = new Set(['deliver', 'restore', 'store', 'sell', 'quest']);

function normalizeBehavior(behavior) {
  return {
    scenarios: Array.isArray(behavior?.scenarios) ? behavior.scenarios : [],
    reactions: { ...DEFAULT_REACTIONS, ...(behavior?.reactions || {}) }
  };
}

/** Навык, который нужно освоить для шага (null — не нужен). */
function stepSkill(step) {
  // Простое снаряжение и материалы на него по указу «🐉 Боссы» — без освоения (решения владельца
  // 2026-12-21 и 2026-12-25, GDD §3.15.3).
  if (step.anySkill) return null;
  if (step.type === 'gather') return GATHERABLES[step.resource]?.skill || null;
  if (step.type === 'craft') return RECIPES[step.recipe]?.skill || null;
  if (step.type === 'hunt') return 'hunting';
  if (step.type === 'sell') return 'trading';
  if (step.type === 'build') return 'construction';
  if (step.type === 'siege') return 'siege';
  if (step.type === 'research') return 'scholarship';
  if (step.type === 'city') return SETTLEMENT.roles[step.role]?.skill || null;
  return null;
}

/** Неосвоенные навыки сценария: пусто — сценарий можно включать в АФК (GDD §3.5.3). */
function missingMastery(scenario, mastered) {
  const missing = new Set();
  for (const step of scenario.steps || []) {
    const skill = stepSkill(step);
    if (skill && !mastered.has(skill)) missing.add(skill);
  }
  return [...missing];
}

/** Лимиты сложности поведения от навыков (GDD §3.5.5). skills — [{skill, practice, mastered_at}] */
/** bonus — знание «Сложное поведение» страны (слой 9c): сверх потолков. */
function behaviorLimits(skills, bonus = null) {
  const masteredWork = skills.filter((s) => s.mastered_at && (GATHER_SKILLS.has(s.skill) || CRAFT_SKILLS.has(s.skill))).length;
  const milestones = skills.reduce((n, s) => n + MILESTONES.filter((m) => Number(s.practice) >= m).length, 0);
  return {
    scenarios: Math.min(LIMITS.scenarios.max, LIMITS.scenarios.base + masteredWork) + (bonus?.scenarios || 0),
    steps: Math.min(LIMITS.steps.max, LIMITS.steps.base + milestones) + (bonus?.steps || 0)
  };
}

function countOf(inventory, typeKey) {
  return inventory.filter((i) => i.type_key === typeKey).reduce((s, i) => s + Number(i.quantity), 0);
}

/** Свободные ячейки инвентаря (ячейка — стопка одного типа). */
function freeSlots(inventory) {
  return Math.max(0, INVENTORY.baseSlots - gathering.inventoryLoad(inventory).slots);
}

/** Условие уточнения сценария. */
function checkCondition(cond, w) {
  switch (cond.field) {
    case 'item_count': {
      const c = countOf(w.inventory, cond.item);
      return cond.op === '<' ? c < cond.n : c >= cond.n;
    }
    // Склад рода (все действующие склады): «запускать, если на складе есть X» — против порожних
    // караванов; «< n» — добывать, пока запас мал.
    case 'stock_count': {
      const c = Number(w.stock?.[cond.item] || 0);
      return cond.op === '<' ? c < cond.n : c >= cond.n;
    }
    case 'free_slots': return freeSlots(w.inventory) >= cond.n;
    case 'hp_pct': return w.hpPct < cond.n;
    case 'fatigue': return Number(w.fatigue) >= cond.n;
    case 'inventory_full': return freeSlots(w.inventory) === 0;
    // Сезоны работы сценария (GDD §3.11.5): пустой список — любой сезон.
    case 'season': return !cond.seasons?.length || cond.seasons.includes(worldSim.seasonAt(w.now).key);
    default: return false;
  }
}

function allTrue(conds, w) {
  return (conds || []).every((c) => checkCondition(c, w));
}

function anyTrue(conds, w) {
  return (conds || []).some((c) => checkCondition(c, w));
}

/** Лучшая еда из инвентаря, которую можно съесть сейчас. Травяной чай сам слайм не пьёт: характер меняет только игрок (GDD §3.5.7). */
function bestFood(inventory, foodSlots, now, reactions = DEFAULT_REACTIONS, { allowJunk = false } = {}) {
  // Лучшее — по сумме бонусов с учётом качества (GDD §3.5.2); при равенстве — стопка лучшего качества.
  // Реакция «несвежая еда»: еду хуже порога не трогает (риск отравления).
  const minQ = BAD_FOOD.minQuality[reactions?.badFood?.action] || 1;
  const worth = (i) => { const b = needs.foodBonus(i.type_key, i.quality); return b.hp + b.stamina; };
  return inventory
    .filter((i) => FOODS[i.type_key] && !FOODS[i.type_key].temperament && (allowJunk || !FOODS[i.type_key].junk) && (i.quality ?? 3) >= minQ && !needs.eatRefusal(foodSlots, i.type_key, now) && !needs.poisonedBy(foodSlots, i.type_key, now))
    .sort((a, b) => worth(b) - worth(a) || (b.quality ?? 3) - (a.quality ?? 3))[0] || null;
}

/** Инструмент навыка сломался, и рабочего нет: надет сломанный (неразрушимый) или прежний исчез — broken (slimes.broken_tool). */
function toolBroken(equipped, skill, broken = null) {
  const tools = (equipped || []).filter((i) => GEAR[i.type_key]?.tool?.skill === skill);
  if (!tools.length) return broken === skill;
  return tools.every((i) => Number(i.durability) <= 0);
}

/**
 * Шаг сценария: что делать сейчас.
 * @returns {{done:true}|{fail:string}|{action:object}}
 */
function evalStep(step, i, state, w) {
  const started = state.started || 0;
  const skill = stepSkill(step);
  if (skill && !w.mastered.has(skill)) return { fail: 'not_mastered' };

  if (step.type === 'go') {
    const target = w.targets[`${state.scenario_id}:${i}`];
    if (!target) return { fail: 'no_target' };
    if (target.q === w.q && target.r === w.r) return { done: true };
    if (started >= 1) return { fail: 'no_path' }; // уже пытались — и не дошли
    return { action: { type: 'move', to: target } };
  }

  if (step.type === 'gather') {
    const g = GATHERABLES[step.resource];
    if (step.until?.kind === 'count' && countOf(w.inventory, step.resource) >= step.until.n) return { done: true };
    if (step.until?.kind === 'times' && started >= step.until.n) return { done: true };
    if (!g || !g.terrains.includes(w.cell.terrain) || w.cell.is_town || w.cell.spoiled?.includes(step.resource)) return { fail: 'not_here' };
    // Не сезон или запас территории истощён (слой 6): сценарий дальше не идёт.
    const blocked = w.blocked?.[step.resource];
    if (blocked) return { fail: blocked };
    if (gathering.inventoryFits(w.inventory, step.resource, 1, w.limits)) {
      // «Пока сумка не заполнится» — цель достигнута.
      if (step.until?.kind === 'full') return { done: true };
      // Сумка полна, а дальше в сценарии есть шаг, который её разгрузит (сдать на стройку,
      // на склад, продать, квест) — добыча на этот проход закончена, идём дальше (баг 2026-12-08:
      // «сценарий остановлен», а он шёл строить).
      if ((w.restSteps || []).some((s) => UNLOAD_STEPS.has(s.type))) return { done: true };
      if (w.reactions.inventoryFull.action !== 'stop') return { done: true };
      // Разгрузить некуда — честно: сколько несёт, сколько влезает, почему до цели не дойти.
      const load = gathering.inventoryLoad(w.inventory);
      return {
        fail: 'inventory_full',
        params: {
          item: step.resource, n: countOf(w.inventory, step.resource), want: step.until?.kind === 'count' ? step.until.n : '—',
          kg: Math.round(load.weight * 10) / 10, max: w.limits?.baseWeightKg ?? '—'
        }
      };
    }
    if (g.heavy && toolBroken(w.equipped, g.skill, w.brokenTool) && w.reactions.toolBroken.action === 'skip') return { done: true };
    return { action: { type: 'gather', resource: step.resource } };
  }

  if (step.type === 'craft') {
    if (!RECIPES[step.recipe]) return { done: true }; // рецепт убран из игры (чеканка, GDD §4.1)
    if (step.until?.kind === 'times' && started >= step.until.n) return { done: true };
    if (crafting.missingInputs(step.recipe, w.counts).length) return { done: true };
    return { action: { type: 'craft', recipe: step.recipe } };
  }

  if (step.type === 'hunt') {
    // Охота ради вещи (указ «🐉 Боссы»): пока в сумке не наберётся n.
    if (step.until?.kind === 'have' && countOf(w.inventory, step.until.resource) >= step.until.n) return { done: true };
    if (step.until?.kind === 'wins' && started >= step.until.n) return { done: true };
    if (step.until?.kind === 'hp_above' && w.hpPct <= step.until.pct) return { done: true };
    const monsters = combatSim.monstersAt({ terrain: w.cell.terrain, isStarterZone: w.cell.is_starter_zone, regionKey: w.cell.region_key, town: w.cell.is_town, now: w.now });
    if (!monsters.length) return { fail: 'no_monsters' };
    if (w.blocked?.[GAME.resource] === 'depleted') return { fail: 'game_depleted' };
    if (freeSlots(w.inventory) === 0 && w.reactions.inventoryFull.action === 'stop') return { fail: 'inventory_full' };
    return { action: { type: 'hunt', tactic: step.tactic || 'counter' } };
  }

  // ── Логистика (слой 7c): склад, рынок, стройка. Мгновенные действия — один раз за проход шага.
  if (step.type === 'store') {
    if (!w.here?.storage) return { fail: 'no_storage' };
    if (started >= 1) return { done: true };
    // Склад вид не принимает (GDD §4.4.2): просили именно его — сказать игроку, «всё» — кроме него.
    const refused = w.here.storage.refused || [];
    if (refused.includes(step.resource) && countOf(w.inventory, step.resource) > (step.keep || 0)) return { fail: 'storage_refused', params: { item: step.resource } };
    const any = w.inventory.some((i) => (step.resource === 'all' ? !FOODS[i.type_key] && !refused.includes(i.type_key) : i.type_key === step.resource))
      && (!step.keep || countOf(w.inventory, step.resource) > step.keep);
    return any ? { action: { type: 'store', resource: step.resource, ...(step.keep ? { keep: step.keep } : {}) } } : { done: true };
  }

  if (step.type === 'fetch') {
    if (!w.here?.storage) return { fail: 'no_storage' };
    // working — готовый инструмент по указу: сломанный в сумке не в счёт.
    const have = step.working ? w.inventory.filter((i) => i.type_key === step.resource && Number(i.durability) > 0).length : countOf(w.inventory, step.resource);
    if (started >= 1 || have >= step.n) return { done: true };
    if (!(w.here.storage.counts[step.resource] > 0)) return { done: true };
    return { action: { type: 'fetch', resource: step.resource, n: step.n, ...(step.working ? { working: true } : {}) } };
  }

  if (step.type === 'sell') {
    if (!w.here?.market) return { fail: 'no_market' };
    if (started >= 1 || !countOf(w.inventory, step.resource)) return { done: true };
    return { action: { type: 'sell', resource: step.resource, n: step.n, coin: step.coin, price: step.price } };
  }

  if (step.type === 'collect') {
    if (!w.here?.market) return { fail: 'no_market' };
    if (started >= 1 || !w.here.market.money) return { done: true };
    return { action: { type: 'collect' } };
  }

  if (step.type === 'deliver') {
    if (!w.here?.site) return { fail: 'no_site' };
    if (started >= 1) return { done: true };
    return { action: { type: 'deliver', buildingId: w.here.site.id } };
  }

  // Сдать на содержание или ремонт постройки (указ «🏗 Стройка», GDD §3.15.3): клетка — из шага «Идти» перед ним.
  if (step.type === 'restore') {
    if (started >= 1) return { done: true };
    return { action: { type: 'restore', buildingId: step.buildingId } };
  }

  if (step.type === 'build') {
    if (!w.here?.site) return { done: true }; // достроено — шаг выполнен
    if (!w.here.site.hasStock) return { done: true };
    return { action: { type: 'build', buildingId: w.here.site.id } };
  }

  // Городское дело (слой 9d): в ратуше поселения.
  if (step.type === 'city') {
    if (!w.here?.hall) return { fail: 'no_hall' };
    if (step.until?.kind === 'times' && started >= step.until.n) return { done: true };
    return { action: { type: 'city', role: step.role } };
  }

  // Исследование (слой 9c): в библиотеке, где выбрано знание.
  if (step.type === 'research') {
    if (!w.here?.library) return { fail: 'no_library' };
    if (step.until?.kind === 'times' && started >= step.until.n) return { done: true };
    return { action: { type: 'research' } };
  }

  // Осада (слой 9b): на территории-цели войны, пока усадьба стоит.
  if (step.type === 'siege') {
    if (!w.here?.siege) return { done: true }; // войны здесь нет или усадьба уже разрушена
    return { action: { type: 'siege' } };
  }

  // Квест (слой 8b): у доски взять освоенный квест и/или сдать его. Работу по квесту делают
  // остальные шаги сценария (добыть, отнести, охотиться).
  if (step.type === 'quest') {
    if (!w.here?.board) return { fail: 'no_board' };
    if (started >= 1) return { done: true };
    return { action: { type: 'quest', questId: step.questId } };
  }

  // Надеть снаряжение слота из сумки (указы, GDD §3.15.3; skill — инструмент под навык) — рабочее, самое полезное, при равной пользе — целее.
  if (step.type === 'equip') {
    if (started >= 1) return { done: true };
    const gear = w.inventory
      .filter((i) => GEAR[i.type_key]?.slot === step.slot && Number(i.durability) > 0 && (!step.skill || GEAR[i.type_key].tool?.skill === step.skill))
      .sort((a, b) => equipment.power(b) - equipment.power(a) || Number(b.durability) - Number(a.durability))[0];
    return gear ? { action: { type: 'equip', itemId: gear.id, slot: step.slot } } : { done: true };
  }

  // Бой с боссом территории (указ «🐉 Боссы»): один бой за проход; босса здесь уже нет — шаг выполнен.
  if (step.type === 'raid') {
    if (started >= 1) return { done: true };
    if (!(w.here?.bosses || []).includes(Number(step.bossId))) return { done: true };
    return { action: { type: 'raid', bossId: Number(step.bossId), tactic: step.tactic || 'counter' } };
  }

  if (step.type === 'eat') {
    if (started >= 1) return { done: true };
    const food = bestFood(w.inventory, w.foodSlots, w.now, w.reactions);
    return food ? { action: { type: 'eat', itemId: food.id } } : { done: true };
  }

  // «Поесть со склада» (GDD §3.5.3): прямо со своего склада на клетке, по порции за раз.
  if (step.type === 'eat_store') {
    if (!w.here?.storage) return { fail: 'no_storage' };
    const any = step.food === 'any';
    if (started >= (any ? step.slots : 1)) return { done: true };
    if (any && needs.activeSlots(w.foodSlots, w.now).length >= step.slots) return { done: true };
    const foods = (w.here.storage.foods || []).filter((i) => (any || i.type_key === step.food) && (i.quality ?? 3) >= step.minQuality);
    const food = bestFood(foods, w.foodSlots, w.now, w.reactions);
    return food ? { action: { type: 'eat_store', itemId: food.id } } : { done: true };
  }

  return { fail: 'unknown_step' };
}

/**
 * Решить, что делать слайму в АФК.
 * @param {object} w мир слайма: behavior, afkState, hpPct, fatigue, foodSlots, q, r, cell,
 *   inventory [{id,type_key,quantity}], counts {type_key: n}, equipped, brokenTool (навык сломавшегося инструмента), mastered Set,
 *   targets {'<scenarioId>:<stepIndex>': {q,r}} — клетки шагов «Идти», now,
 *   blocked {resource: 'depleted'|'out_of_season'} — чего на клетке сейчас не добыть,
 *   limits — лимиты сумки, shelter {q,r}|null — убежище,
 *   here { storage: {counts}|null, market: {money}|null, site: {id, hasStock}|null } — что на клетке,
 *   call {q, r, waitUntil}|null — зов колокола (GDD §3.5.11),
 *   work {q, r, left}|null — должность слайма (GDD §3.14.6),
 *   decree {kind, scenario}|{kind, rally:{q,r}}|null — указ правителя, который слайм может выполнить
 *   (GDD §3.15); сценарий указа собирает сервис указов, его клетки «Идти» — в targets;
 *   decreeOnly — только ступень «Указ» (для самоиграйки)
 *   failed — id сценариев, дело которых не началось: сейчас не пробовать
 * @returns {{ action: object, state: object|null, note: {key, params}|null, decree?: true, decreeFailed?: true, scenarioId?: string }}
 *   idle — ни указу, ни сценариям делать нечего (простой, GDD §3.5.7);
 *   scenarioId — действие шага этого сценария игрока (не сон, еда или работа);
 *   decree — действие по указу; decreeFailed — указ не вышел (пропустить его на время)
 */
function decide(w) {
  const behavior = normalizeBehavior(w.behavior);
  const world = { ...w, reactions: behavior.reactions };
  let state = w.afkState || null;
  let note = null;
  // Только ступень «Указ» (самоиграйка: сон, еду и работу она решает сама, GDD §3.15.2).
  const needsFirst = !w.decreeOnly;

  // 1. Реакция «мало здоровья»: прервать дело, поесть или отдохнуть — и отдыхать до
  // hpResumePct, а не до порога: иначе слайм, едва поднявшись над порогом, снова лез в бой,
  // снова падал и каждый раз писал «здоровье на исходе» (баг 2026-12-08).
  const hpThreshold = behavior.reactions.hpLow.threshold;
  const resting = Boolean(state?.resting);
  if (needsFirst && hpThreshold > 0 && (w.hpPct < hpThreshold || (resting && w.hpPct < AFK.hpResumePct))) {
    if (state?.scenario_id) note = { key: 'afk.stopped_hp', params: {} };
    const rest = { resting: true };
    const food = bestFood(w.inventory, w.foodSlots, w.now, behavior.reactions);
    if (food) return { action: { type: 'eat', itemId: food.id }, state: rest, note };
    return { action: { type: 'wait', minutes: AFK.restMinutes }, state: rest, note };
  }
  if (resting) state = null; // отдохнул — к делам

  // 2. Сон: в АФК — заранее, на пороге с учётом дороги домой, по настройке «Где спать» (GDD §3.5.8).
  const bed = needsFirst ? bedAction({ fatigue: w.fatigue, here: { q: w.q, r: w.r }, shelter: w.shelter, reactions: behavior.reactions }) : null;
  if (bed) return { action: bed, state, note };

  // 3. Еда: пустой слот и есть что съесть.
  if (needsFirst && needs.activeSlots(w.foodSlots, w.now).length < 3) {
    const food = bestFood(w.inventory, w.foodSlots, w.now, behavior.reactions);
    if (food) return { action: { type: 'eat', itemId: food.id }, state, note };
  }

  // 3¼. Колокол (GDD §3.5.11): идёт на зов и ждёт там; потом сценарий начнётся заново.
  if (needsFirst && w.call) {
    const c = bellSim.callAction(w.call, w, w.now);
    return { action: c.action, state: null, note, bell: true, arrived: Boolean(c.arrived) };
  }

  // 3½. Работа (GDD §3.14.6): потребность, как сон и еда — до сценариев. Сценарий начнётся
  // заново, когда норма суток выполнена.
  const work = needsFirst ? workAction(w.work, w) : null;
  if (work) return { action: work, state: null, note };

  // 3¾. Указ правителя (GDD §3.15.2): выше сценариев. «Сбор» — дойти и стоять; остальные —
  // сценарий, который собрал сервис указов: он идёт первым в списке, прерванный им сценарий
  // игрока начнётся заново.
  const decree = w.decree || null;
  if (decree?.rally) {
    const rally = rallyAction(decree.rally, w);
    // На месте сбора в АФК — свои сценарии, которым не надо уходить с клетки (GDD §3.15.3, 2027-01-02).
    const here = rally.type === 'wait' && !w.decreeOnly ? rallyScenario(w, state) : null;
    return here || { action: rally, state: { scenario_id: DECREE_RALLY }, note, decree: true };
  }
  const decreeSc = decree?.scenario && !missingMastery(decree.scenario, w.mastered).length ? decree.scenario : null;
  if (state?.scenario_id && isDecreeScenario(state.scenario_id) && state.scenario_id !== decreeSc?.id) state = null; // указ сменился или снят
  if (decreeSc && state?.scenario_id !== decreeSc.id) state = null;
  let decreeFailed = Boolean(decree?.scenario && !decreeSc);

  // 4. Сценарии по приоритету.
  const enabled = behavior.scenarios.filter((s) => s.enabled && !missingMastery(s, w.mastered).length);
  if (decreeSc) enabled.unshift(decreeSc);
  const tried = new Set(w.failed || []); // failed — дело этих сценариев только что не началось
  const out = (res) => {
    const r = { ...res, note };
    if (res.state?.scenario_id && res.state.scenario_id === decreeSc?.id) r.decree = true;
    if (!r.decree && res.state?.scenario_id) r.scenarioId = res.state.scenario_id;
    if (decreeFailed) r.decreeFailed = true;
    return r;
  };
  const markTried = (id) => {
    tried.add(id);
    if (id === decreeSc?.id) decreeFailed = true;
  };
  for (let loop = 0; loop < AFK.maxThinkLoops; loop++) {
    let sc = state && enabled.find((s) => s.id === state.scenario_id);
    if (!sc) {
      state = null;
      sc = enabled.find((s) => !tried.has(s.id) && allTrue(s.refine?.start_if, world));
      if (!sc) return out({ action: { type: 'wait', minutes: AFK.idleRecheckMinutes }, state: null, idle: true });
      state = { scenario_id: sc.id, step: 0, started: 0, origin: { q: w.q, r: w.r }, acted: false };
    }

    if (anyTrue(sc.refine?.stop_if, world)) {
      note = { key: 'afk.stopped_cond', params: { scenario: sc.name } };
      markTried(sc.id);
      state = null;
      continue;
    }

    if (state.step >= sc.steps.length) {
      // Конец сценария: повтор, если он что-то делал за проход (иначе — зацикливание).
      if (sc.refine?.repeat && state.acted && allTrue(sc.refine?.start_if, world)) {
        state = { ...state, step: 0, started: 0, acted: false };
      } else {
        markTried(sc.id);
        state = null;
      }
      continue;
    }

    // Что ещё будет в сценарии: шаги после текущего, а при повторе — и те, что до него.
    const rest = sc.steps.slice(state.step + 1).concat(sc.refine?.repeat ? sc.steps.slice(0, state.step) : []);
    const res = evalStep(sc.steps[state.step], state.step, state, { ...world, restSteps: rest });
    if (res.done) {
      state = { ...state, step: state.step + 1, started: 0 };
      continue;
    }
    if (res.fail) {
      // Указ не вышел — молча (GDD §3.15.4: причину видно на экранах), к сценариям игрока.
      if (sc.id !== decreeSc?.id) note = { key: `afk.fail_${res.fail}`, params: { scenario: sc.name, ...(res.params || {}) } };
      markTried(sc.id);
      state = null;
      continue;
    }
    return out({ action: res.action, state: { ...state, started: (state.started || 0) + 1, acted: true } });
  }
  return out({ action: { type: 'wait', minutes: AFK.idleRecheckMinutes }, state: null, idle: true });
}

/**
 * Ступень «Работа» (GDD §3.14.6): нанят и норма суток не выполнена — на клетке постройки
 * начать смену, иначе идти к ней. work — {q, r, left} (left — минут нормы осталось) или null.
 */
function workAction(work, here) {
  if (!work || !(work.left > 0)) return null;
  if (Number(work.q) === Number(here.q) && Number(work.r) === Number(here.r)) return { type: 'shift' };
  return { type: 'move', to: { q: Number(work.q), r: Number(work.r) }, toWork: true };
}

/** Состояние АФК «стоит на месте сбора» (GDD §3.15.3). */
const DECREE_RALLY = 'decree:rally';

/** Сценарий указа (его id начинается с «decree:») — не сценарий игрока. */
function isDecreeScenario(id) {
  return typeof id === 'string' && id.startsWith('decree:');
}

/**
 * Указ «📍 Сбор» (GDD §3.15.3): не на месте сбора — идти туда, на месте — стоять и перепроверять
 * указ раз в DECREES.rallyRecheckMinutes.
 */
function rallyAction(point, here) {
  if (Number(point.q) === Number(here.q) && Number(point.r) === Number(here.r)) return { type: 'wait', minutes: DECREES.rallyRecheckMinutes, rally: true };
  return { type: 'move', to: { q: Number(point.q), r: Number(point.r) }, toRally: true };
}

/**
 * Указ «📍 Сбор», слайм на месте сбора (GDD §3.15.3, пожелание владельца 2027-01-02): сценарии игрока,
 * которым не надо уходить с клетки. Сценарий, которому надо уйти (шаг «Идти», склад, рынок), на этот
 * круг пропускается — берётся следующий. Делать нечего — null (стоять по указу).
 */
function rallyScenario(w, state) {
  const failed = [...(w.failed || [])];
  let afkState = state && !isDecreeScenario(state.scenario_id) ? state : null;
  for (let loop = 0; loop < AFK.maxThinkLoops; loop++) {
    const res = decide({ ...w, decree: null, afkState, failed });
    if (res.idle || !res.scenarioId) return null;
    if (res.action.type !== 'move') return { ...res, rallyHere: true };
    failed.push(res.scenarioId);
    afkState = null;
  }
  return null;
}

/** Действие боя в АФК по тактике (GDD §3.12, техдизайн слоя 3, §6). */
function tacticAction(tactic, monsterHabit, beats) {
  if (tactic === 'counter') return Object.keys(beats).find((a) => beats[a] === monsterHabit) || 'block';
  return ['melee', 'ranged', 'block'].includes(tactic) ? tactic : 'block';
}

module.exports = {
  decide, workAction, rallyAction, isDecreeScenario, DECREE_RALLY, normalizeBehavior, missingMastery, behaviorLimits, stepSkill, checkCondition, tacticAction, bestFood
};
