'use strict';

// Занятия слайма подслоя 2a: добыча, готовка, еда, сон (техдизайн слоя 2, §2–§7).
// Таймерные занятия завершает событие `slime.activity` (обрабатывает worker).

const digestSim = require('../sim/digest');
const coords = require('../sim/coords');
const players = require('../repositories/players');
const items = require('../repositories/items');
const treasury = require('../repositories/treasury');
const events = require('../repositories/events');
const world = require('../repositories/world');
const needs = require('../sim/needs');
const gathering = require('../sim/gathering');
const worldSim = require('../sim/world');
const worldService = require('./worldService');
const landService = require('./landService');
const land = require('../repositories/land');
const reserves = require('../repositories/reserves');
const buildingSim = require('../sim/building');
const { BUILDINGS, CONSTRUCTION, REST } = require('../constants/buildings');
const { GRAINS, FIELD, ANIMALS, HUSBANDRY } = require('../constants/husbandry');
const husbandrySim = require('../sim/husbandry');
const husbandry = require('./husbandryService');
const houseService = require('./houseService');
const bedService = require('./bedService');
const gearService = require('./gearService');
const realmService = require('./realmService');
const warService = require('./warService');
const roadService = require('./roadService');
const roadsRepo = require('../repositories/roads');
const { ROADS, ROAD_OPS } = require('../constants/roads');
const { roadCost } = require('../sim/roads');
const hex = require('../sim/hex');
const knowledgeService = require('./knowledgeService');
const settlementService = require('./settlementService');
const { SETTLEMENT } = require('../constants/settlement');
const { SCIENCE } = require('../constants/science');
const { WAR } = require('../constants/war');
const bookService = require('./bookService');
const trades = require('../repositories/trades');
const { BANDITRY } = require('../sim/pvp');
const { BOOKS } = require('../constants/books');
const { MILESTONES } = require('../constants/skills');
const crafting = require('../sim/crafting');
const equipment = require('../sim/equipment');
const { GEAR, REPAIR } = require('../constants/equipment');
const skills = require('../sim/skills');
const { createRng } = require('../sim/rng');
const { minutesToMs } = require('../sim/time');
const { GATHERABLES, GATHER_RULES } = require('../constants/gathering');
const { GAME } = require('../constants/world');
const { RECIPES } = require('../constants/recipes');
const { ITEM_TYPES, FOODS, QUALITY_CAP, QUALITY_ICON } = require('../constants/items');
const { FOOD_POISON, FATIGUE, OVERWORK, FOOD } = require('../constants/needs');
const behaviorSim = require('../sim/behavior');
const jobService = require('./jobService');
const inspirationSim = require('../sim/inspiration');
const { JOBS, STEWARD, EXTRACTION } = require('../constants/jobs');
const extractionSim = require('../sim/extraction');
const processingSim = require('../sim/processing');
const { isAuto } = require('../sim/autoplay');
const { anotherTemperament } = require('../sim/temperament');
const { AUTOPLAY } = require('../constants/autoplay');
const { TEMPERAMENTS, JUNK } = require('../constants/autoplay');
const { scheduleThink } = require('./afkService');
const worldFeed = require('./worldFeedService');
const tutorial = require('./tutorialService');
const realmRepo = require('../repositories/realm');
const intruders = require('../sim/intruders');
const { slimeLabel } = require('../sim/slime-tag');
const { stacks } = require('../sim/diary');
const { escapeHtml } = require('../utils/html');

const ACTIVITY_EVENT = 'slime.activity';

// В АФК результаты отдельных занятий не присылаются (техдизайн слоя 3, §8) — только журнал.
// Обычный шаг стройки, городских работ, науки и осады — тоже (баг 2026-12-15: «в АФК, а как
// вручную»); открытое знание, конец осады и пропавшая работа — приходят.
const AFK_SILENT = new Set(['gather.success', 'gather.fail', 'craft.done', 'craft.made', 'sleep.done', 'sleep.done_rested', 'sleep.done_sick', 'gather.inventory_full', 'farm.done_sow', 'farm.done_water', 'farm.done_harvest', 'farm.done_feed', 'farm.done_collect', 'farm.done_slaughter', 'farm.failed',
  'build.progress', 'science.research_done', 'war.siege_hit', ...Object.keys(SETTLEMENT.roles).map((role) => `settlement.done_${role}`)]);

class ActivityError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // not_found | dead | busy | exhausted | not_here | inventory_full | no_inputs | not_food | same_food | slots_full | not_tired
    this.details = details;
  }
}

function createActivityService({ database, clock, rngFor = (eventId) => createRng(Number(eventId)) }) {
  /** Общая подготовка: слайм жив, свободен (путь прерывается), не падает от усталости. */
  async function lockFreeSlime(db, slimeId, { allowExhausted = false } = {}) {
    const slime = await players.getSlime(db, slimeId, { forUpdate: true });
    if (!slime) throw new ActivityError('not_found');
    if (slime.state === 'dead') throw new ActivityError('dead');
    if (slime.activity && slime.activity.type !== 'move') throw new ActivityError('busy', { type: slime.activity.type });
    if (!allowExhausted && needs.isExhausted(slime.fatigue)) throw new ActivityError('exhausted');
    if (slime.activity?.type === 'move') {
      await events.cancelEvent(db, slime.activity_event_id);
      await players.updateSlimeState(db, slime.id, { q: slime.q, r: slime.r, activity: null, activityEventId: null });
      slime.activity = null;
    }
    return slime;
  }

  async function schedule(db, slime, activity, minutes) {
    const dueAt = new Date(clock.now().getTime() + minutesToMs(minutes));
    const eventId = await events.scheduleEvent(db, { type: ACTIVITY_EVENT, dueAt, payload: { slimeId: slime.id } });
    await players.updateSlimeState(db, slime.id, {
      q: slime.q, r: slime.r, activity: { ...activity, minutes, started_at: clock.now().toISOString() }, activityEventId: eventId
    });
    return { dueAt, minutes };
  }

  /** Здоровье и выносливость сейчас (во сне — вдвое быстрее, GDD §3.5.1). */
  function vitalsAt(slime, now) {
    const max = needs.maxStats(slime.food_slots, now);
    const sleeping = slime.activity?.type === 'sleep';
    return {
      hp: slime.state === 'dead' ? 0 : needs.currentHp({ hp: slime.hp, hpAt: slime.hp_at, max: max.hp, now, sickUntil: slime.sick_until, sleeping }),
      stamina: needs.currentStamina({ stamina: slime.stamina, staminaAt: slime.stamina_at, max: max.stamina, now, sleeping })
    };
  }

  function staminaOf(slime, now) {
    const max = needs.maxStats(slime.food_slots, now).stamina;
    return needs.currentStamina({ stamina: slime.stamina, staminaAt: slime.stamina_at, max, now, sleeping: slime.activity?.type === 'sleep' });
  }

  /** Начать добычу ресурса на текущей клетке. */
  /** opts.overfill — Хомяк в самоиграйке тащит сверх сумки (GDD §3.5.7). */
  async function startGather(slimeId, resource, { overfill = false } = {}) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await lockFreeSlime(db, slimeId);
      const cell = await world.getCellInfo(db, slime.q, slime.r);
      if (!GATHERABLES[resource] || !gathering.gatherablesAt(cell.terrain, { town: cell.is_town, spoiled: cell.spoiled }).includes(resource)) {
        throw new ActivityError('not_here');
      }
      // Сезон и запас территории (GDD §3.6.1, §3.11; слой 6), доступ к чужой земле (слой 7).
      // АФК, самоиграйка, указ: последнее, что уже добывает слайм рода, не делят (GDD §3.6.1).
      const blocker = await worldService.gatherBlocker(db, cell, resource, now, { slime: isAuto(slime) ? slime : null });
      if (blocker) throw new ActivityError(blocker);
      const access = await landService.gatherAccess(db, cell, slime);
      if (access.blocker) throw new ActivityError(access.blocker, access.toll ? { coin: access.toll.coin, amount: access.toll.amount } : {});
      const inv = await items.listInventory(db, slime.id);
      if (!overfill && gathering.inventoryFits(inv, resource, 1, await items.inventoryLimits(db, slime.id))) throw new ActivityError('inventory_full');
      const staminaEnough = staminaOf(slime, now) >= GATHER_RULES.heavyStaminaCost;
      const equipped = await items.listEquipped(db, slime.id);
      // Дефицит (GDD §3.6.1): мало запаса — искать дольше и чаще провал.
      const scarce = worldSim.scarcity(cell.territory_id ? await reserves.lockReserve(db, cell.territory_id, resource) : null);
      const plan = gathering.gatherPlan({
        resource, equipped, staminaEnough, scarce, foodMultiplier: needs.durationMultiplier(slime.food_slots, now), worldMultiplier: worldSim.effectsAt(now).gatherMultiplier
      });
      if (access.toll) await landService.payToll(db, slime, access.toll); // пошлина — за каждую добычу
      return schedule(db, slime, { type: 'gather', resource, staminaEnough, scarceFail: scarce.fail, ...(plan.slow.length ? { slow: plan.slow } : {}), ...(overfill ? { overfill: true } : {}) }, plan.minutes);
    });
  }

  /** Начать готовку: материалы забираются сразу (при отмене — возвращаются). */
  /** opts.tinker — Изобретатель в самоиграйке: «бабах» или блюдо на ступень лучше (GDD §3.5.7). */
  async function startCraft(slimeId, recipeKey, { tinker = false } = {}) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const recipe = RECIPES[recipeKey];
      if (!recipe) throw new ActivityError('no_inputs');
      const slime = await lockFreeSlime(db, slimeId);
      const counts = await items.spendable(db, slime.id);
      const missing = crafting.missingInputs(recipeKey, counts);
      if (missing.length) throw new ActivityError('no_inputs', { missing });
      // Мастерские (слой 7b): станок обязателен для ткачества; мастерская навыка
      // ускоряет и улучшает качество.
      const here = await landService.buildingHere(db, slime, (b, def) => (recipe.station && def.station === recipe.station) || def.workshop?.skill === recipe.skill);
      const usable = here?.usable ? here : null;
      if (recipe.station && usable?.def.station !== recipe.station) throw new ActivityError('need_station', { station: recipe.station });
      if (recipe.knowledge && !(await knowledgeService.has(db, slime.house_id, recipe.knowledge))) {
        throw new ActivityError('need_knowledge', { knowledge: recipe.knowledge });
      }
      const workshop = usable?.def.workshop?.skill === recipe.skill ? usable.def.workshop : null;
      if (usable?.toll && (recipe.station || workshop)) await landService.payToll(db, slime, usable.toll);
      const taken = {}; // что списано по качеству — вернуть тем же при «Стоп»
      for (const [typeKey, n] of Object.entries(recipe.inputs)) {
        taken[typeKey] = await items.takeFromInventory(db, slime.id, typeKey, n);
      }
      const L = workshop ? await settlementService.sizeOf(db, usable.building.territory_id) : 0;
      const minutes = recipe.minutes * needs.durationMultiplier(slime.food_slots, now) * (workshop?.speed || 1) * (1 - SETTLEMENT.bonus.craftSpeed * L);
      // Знание «Мастерство» страны владельца мастерской — +2 к качеству вместо +1 (слой 9c).
      const quality = workshop ? ((await knowledgeService.has(db, usable.building.house_id, 'mastery')) ? SCIENCE.effects.masteryQuality : workshop.quality) : 0;
      return schedule(db, slime, { type: 'craft', recipe: recipeKey, qualityBonus: quality, taken, ...(tinker ? { tinker: true } : {}) }, minutes);
    });
  }

  /**
   * Починить предмет (GDD §4.2; слой 6b): материал списывается сразу и уничтожается, по таймеру
   * прочность — до нового максимума (каждая починка −5 % максимума). Практика — навыку мастера.
   */
  async function startRepair(slimeId, itemId) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await lockFreeSlime(db, slimeId);
      const { rows } = await db.query(
        "SELECT * FROM items WHERE id = $1 AND container_type = 'slime' AND container_id = $2 FOR UPDATE",
        [itemId, slime.id]
      );
      const plan = rows[0] && equipment.repairPlan(rows[0]);
      if (!plan) throw new ActivityError('nothing_to_repair');
      // В кожевне починка её навыка дешевле (слой 7b).
      const here = await landService.buildingHere(db, slime, (b, def) => def.workshop?.skill === plan.skill);
      const discount = here?.usable && here.def.workshop?.skill === plan.skill ? here.def.workshop.repairDiscount : 0;
      if (discount) plan.cost = Math.max(1, Math.ceil(plan.cost * (1 - discount)));
      const taken = await items.takeFromInventory(db, slime.id, plan.material, plan.cost);
      if (!taken) throw new ActivityError('no_inputs', { missing: [plan.material] });
      const minutes = REPAIR.minutes * needs.durationMultiplier(slime.food_slots, now);
      return schedule(db, slime, { type: 'repair', itemId: Number(itemId), typeKey: rows[0].type_key, material: plan.material, cost: plan.cost, taken }, minutes);
    });
  }

  /**
   * Строить (GDD §3.9.2; слой 7a): строитель на клетке стройки вкладывает снесённое в прогресс.
   * Навык «Строительство»; у постройки — минимальная практика строителя.
   */
  async function startBuild(slimeId, buildingId) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await lockFreeSlime(db, slimeId);
      const b = await land.getBuilding(db, buildingId);
      if (!b || b.status !== 'site') throw new ActivityError('not_site');
      if (b.q !== slime.q || b.r !== slime.r) throw new ActivityError('not_here');
      const skill = await items.getSkill(db, slime.id, 'construction');
      const min = BUILDINGS[b.kind].builder;
      if (skill.practice < min) throw new ActivityError('builder_skill', { min });
      const step = buildingSim.buildStep(b.kind, b.used, await land.siteStock(db, b.id), skill.practice);
      if (!Object.keys(step.take).length) throw new ActivityError('nothing_to_build');
      const minutes = CONSTRUCTION.minutes * needs.durationMultiplier(slime.food_slots, now);
      return schedule(db, slime, { type: 'build', buildingId: Number(b.id), kind: b.kind }, minutes);
    });
  }

  /**
   * Ферма (слой 7b): весной сев зерна, летом полив, осенью жатва — по календарю сезонов.
   * op: sow | water | harvest. Семена берутся при начале; при отмене возвращаются.
   */
  async function startFarm(slimeId, buildingId, op) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await lockFreeSlime(db, slimeId);
      const here = await landService.buildingHere(db, slime, (b) => Number(b.id) === Number(buildingId));
      if (!here || !husbandrySim.yardDef(here.building.kind)) throw new ActivityError('not_here');
      if (!here.usable) throw new ActivityError('land_closed');
      const b = here.building;
      const yard = husbandrySim.yardOf(b, now);
      const no = husbandrySim.refusal(b, yard, op, now);
      if (no) throw new ActivityError(no);
      const animal = husbandrySim.animalOf(b);
      // Зерно на посев и в кормушку — из сумки, сразу; прервал — вернулось.
      let taken = null;
      if (op === 'sow' || op === 'feed') {
        const have = await items.countByType(db, slime.id);
        const total = GRAINS.reduce((n, g) => n + (have[g] || 0), 0);
        if (op === 'sow' ? total < FIELD.seeds : !total) throw new ActivityError(op === 'sow' ? 'no_seed' : 'no_feed', { n: FIELD.seeds });
        taken = await takeGrain(have, op === 'sow' ? FIELD.seeds : Math.floor(husbandrySim.troughMax(animal) - yard.trough), (g, n) => items.takeFromInventory(db, slime.id, g, n));
      } else if (op !== 'water') {
        const limits = await items.inventoryLimits(db, slime.id);
        const inv = await items.listInventory(db, slime.id);
        if (Object.keys(yieldOf(animal, op)).some((t) => gathering.inventoryFits(inv, t, 1, limits))) throw new ActivityError('inventory_full');
      }
      if (here.toll) await landService.payToll(db, slime, here.toll);
      const minutes = HUSBANDRY.minutes * needs.durationMultiplier(slime.food_slots, now);
      return schedule(db, slime, { type: 'farm', op, buildingId: Number(b.id), kind: b.kind, ...(taken ? { grain: taken } : {}) }, minutes);
    });
  }

  /** Взять n зерна по видам (дикое — первым). have — сколько есть; take(вид, сколько) — списать. @returns {Object<string, *>} */
  async function takeGrain(have, n, take) {
    const out = {};
    let left = n;
    for (const g of GRAINS) {
      const q = Math.min(left, have[g] || 0);
      if (q <= 0) continue;
      const parts = await take(g, q);
      if (!parts) continue;
      out[g] = { n: q, parts };
      left -= q;
    }
    return out;
  }
  const grainCount = (grain) => Object.values(grain || {}).reduce((n, g) => n + g.n, 0);

  /** Что даёт действие op: { вид: сколько с единицы }. */
  function yieldOf(animal, op) {
    if (!animal) return { [FIELD.crop]: 1 };
    return op === 'slaughter' ? ANIMALS[animal].slaughter : { [ANIMALS[animal].goods.item]: 1 };
  }

  /**
   * Снять со двора: жатва, сбор или забой одной головы. put(вид, сколько) — положить, вернуть, сколько вошло;
   * share — какую долю снимаем (разбой), practice — надбавка за практику. @returns {{ yard, got: {вид: n} }}
   */
  async function gatherYard(b, yard, op, { put, random, practice: p = 0, share = 1 }) {
    const animal = husbandrySim.animalOf(b);
    const got = {};
    const add = async (type, n) => { const q = n > 0 ? await put(type, n) : 0; if (q > 0) got[type] = (got[type] || 0) + q; return q; };
    if (op === 'slaughter') {
      for (const [type, n] of Object.entries(ANIMALS[animal].slaughter)) await add(type, husbandrySim.withBonus(n, p, random));
      return { yard: { ...yard, heads: yard.heads - 1 }, got };
    }
    const base = animal ? Math.floor(yard.goods + 1e-6) : husbandrySim.ripeNow(yard);
    const units = share < 1 ? Math.ceil(base * share) : base;
    const want = husbandrySim.withBonus(units, p, random);
    if (!want) return { yard, got };
    const fit = await add(Object.keys(yieldOf(animal, op))[0], want);
    const used = Math.min(units, Math.ceil(units * (fit / want))); // не влезло — осталось во дворе
    return { yard: animal ? { ...yard, goods: Math.max(0, yard.goods - used) } : husbandrySim.reap(yard, used), got };
  }

  /** Положить в сумку, сколько влезет, с природным качеством. */
  const putToBag = (db, slime, rng) => async (type, n) => {
    const inv = await items.listInventory(db, slime.id);
    const limits = await items.inventoryLimits(db, slime.id);
    let q = n;
    while (q > 0 && gathering.inventoryFits(inv, type, q, limits)) q -= 1;
    if (q > 0) for (const x of gathering.rollNaturalQuality(rng, q)) await items.addToInventory(db, slime.id, { typeKey: type, quantity: x.quantity, quality: x.quality });
    return q;
  };

  // ── Книги (слой 8a) ─────────────────────────────────────────────────────────

  async function takeCost(db, slime, cost) {
    const counts = await items.countByType(db, slime.id);
    const missing = Object.entries(cost).filter(([k, n]) => (counts[k] || 0) < n).map(([k]) => k);
    if (missing.length) throw new ActivityError('no_inputs', { missing });
    const taken = {};
    for (const [k, n] of Object.entries(cost)) taken[k] = await items.takeFromInventory(db, slime.id, k, n);
    return taken;
  }

  /** Написать книгу вехи milestone навыка skill: Грамотность и своя практика до этой вехи. */
  async function startWrite(slimeId, skill, milestone) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await lockFreeSlime(db, slimeId);
      if (!(await bookService.perksOf(db, slime.id)).has('literacy')) throw new ActivityError('need_literacy');
      const s = await items.getSkill(db, slime.id, skill);
      if (!(milestone >= 0 && MILESTONES[milestone] && s.practice >= MILESTONES[milestone])) throw new ActivityError('book_too_high');
      const taken = await takeCost(db, slime, BOOKS.write.cost);
      const minutes = BOOKS.write.minutes * needs.durationMultiplier(slime.food_slots, now);
      return schedule(db, slime, { type: 'book', op: 'write', skill, milestone, cost: BOOKS.write.cost, taken }, minutes);
    });
  }

  /** Переписать книгу из сумки (она не тратится): копия хранит автора и переписчика. */
  async function startCopy(slimeId, itemId) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await lockFreeSlime(db, slimeId);
      if (!(await bookService.perksOf(db, slime.id)).has('literacy')) throw new ActivityError('need_literacy');
      const book = (await bookService.booksOf(db, slime.id)).find((b) => String(b.id) === String(itemId));
      if (!book) throw new ActivityError('no_book');
      const taken = await takeCost(db, slime, BOOKS.copy.cost);
      const minutes = BOOKS.copy.minutes * needs.durationMultiplier(slime.food_slots, now);
      return schedule(db, slime, { type: 'book', op: 'copy', ...book.attrs, cost: BOOKS.copy.cost, taken }, minutes);
    });
  }

  /** Прочитать книгу — в убежище; открывает следующую веху навыка; книга исчезает. */
  async function startRead(slimeId, itemId) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await lockFreeSlime(db, slimeId);
      const book = (await bookService.booksOf(db, slime.id)).find((b) => String(b.id) === String(itemId));
      if (!book) throw new ActivityError('no_book');
      if (!(await houseService.sleepsInShelter(db, slime, now))) throw new ActivityError('read_in_shelter');
      const s = await items.getSkill(db, slime.id, book.attrs.skill);
      if (Number(s.theory || 0) !== book.attrs.milestone) throw new ActivityError('wrong_book', { theory: Number(s.theory || 0) });
      await db.query('DELETE FROM items WHERE id = $1', [book.id]); // при отмене — вернём
      const minutes = BOOKS.readMinutesPerMilestone * (book.attrs.milestone + 1) * needs.durationMultiplier(slime.food_slots, now);
      return schedule(db, slime, { type: 'book', op: 'read', ...book.attrs }, minutes);
    });
  }

  // ── Разбой (слой 8c, GDD §6.3.2) ────────────────────────────────────────────

  /** Контейнер добычи разбоя: склад рода, шалаша или усадьбы — или снесённое на стройку. */
  function banditryContainer(b) {
    if (houseService.STORAGE_KINDS.includes(b.kind) && ['active', 'neglected'].includes(b.status)) return 'storage';
    if (b.status === 'site') return 'site';
    return null;
  }

  /**
   * Разграбить чужой склад или стройку, стоя на их клетке: 30 игровых минут. Владелец узнаёт
   * сразу; у него появляется повод для войны против рода разбойника (войны — слой 9).
   */
  async function startBanditry(slimeId, buildingId) {
    return database.transaction(async (db) => {
      const slime = await lockFreeSlime(db, slimeId);
      const b = await land.getBuilding(db, buildingId);
      if (!b || !banditryContainer(b) || b.q !== slime.q || b.r !== slime.r) throw new ActivityError('not_here');
      if (b.house_id === slime.house_id) throw new ActivityError('own_building');
      // Стартовая зона — абсолютная защита: ни ПК, ни разбоя (GDD §6.3, §15.4).
      if ((await world.getCellInfo(db, b.q, b.r))?.is_starter_zone) throw new ActivityError('starter_zone');
      if (await (await require('./realmPeace').peaceAt(db, slime))(b.house_id)) throw new ActivityError('own_country'); // GDD §6.3.1
      // Работник на смене сторожит склад (GDD §3.14.3): сначала победить его в бою.
      const { rows: [guard] } = await db.query(
        "SELECT s.id FROM jobs j JOIN slimes s ON s.id = j.slime_id WHERE j.building_id = $1 AND s.activity->>'type' = 'shift'", [b.id]
      );
      if (guard) throw new ActivityError('guarded');
      if (husbandry.robbedRecently(b, clock.now())) throw new ActivityError('robbed_recently', { hours: HUSBANDRY.robCooldownHours });
      await db.query('INSERT INTO casus_belli (house_id, against_house_id, reason) VALUES ($1, $2, $3)', [b.house_id, slime.house_id, 'banditry']);
      const { rows: [house] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [b.house_id]);
      await events.enqueueMessage(db, {
        chatId: house.user_id,
        payload: {
          key: 'banditry.alarm',
          params: {
            name: escapeHtml(slimeLabel(slime)), house: await realmRepo.houseLabelParam(db, slime.house_id, { html: true }),
            min: intruders.etaMinutes(minutesToMs(BANDITRY.minutes)), ...coords.params(b)
          },
          keys: { kind: `building.${b.kind}` },
          buttons: [{ key: 'holdings.btn_open', data: 'ho:o' }]
        }
      });
      return schedule(db, slime, { type: 'banditry', buildingId: Number(b.id), kind: b.kind }, BANDITRY.minutes);
    });
  }

  // ── Исследование (слой 9c, GDD §3.10.1) ─────────────────────────────────────

  /** Исследовать в библиотеке на клетке: очки — стране владельца на выбранное им знание. */
  async function startResearch(slimeId) {
    return database.transaction(async (db) => {
      const slime = await lockFreeSlime(db, slimeId);
      const here = await landService.buildingHere(db, slime, 'library');
      if (!here) throw new ActivityError('not_here');
      if (!here.usable) throw new ActivityError('land_closed');
      const target = here.building.state?.target;
      if (!target) throw new ActivityError('no_target');
      if (here.toll) await landService.payToll(db, slime, here.toll);
      return schedule(db, slime, { type: 'research', libraryId: Number(here.building.id), target }, SCIENCE.research.minutes);
    });
  }

  // ── Городские дела (слой 9d, GDD §3.9.6) ───────────────────────────────────

  /** Уборка / врачевание / стража в ратуше на клетке слайма. role: sweeper | healer | guard. */
  async function startCityWork(slimeId, role) {
    if (!SETTLEMENT.roles[role]) throw new ActivityError('not_here');
    return database.transaction(async (db) => {
      const slime = await lockFreeSlime(db, slimeId);
      const here = await landService.buildingHere(db, slime, (b) => b.kind === 'town_hall' && !b.upgrade_of && !b.quarter_of);
      if (!here) throw new ActivityError('not_here');
      if (!here.usable) throw new ActivityError('land_closed');
      if (here.toll) await landService.payToll(db, slime, here.toll);
      return schedule(db, slime, { type: 'city', role, hallId: Number(here.building.id) }, SETTLEMENT.work.minutes);
    });
  }

  // ── Осада (слой 9b, GDD §3.12.6) ───────────────────────────────────────────

  /** Осаждать усадьбу территории-цели войны: только когда на ней нет слаймов защитника. */
  async function startSiege(slimeId) {
    return database.transaction(async (db) => {
      const slime = await lockFreeSlime(db, slimeId);
      const war = await warService.siegeWarAt(db, slime);
      if (!war) throw new ActivityError('no_war');
      if (!(await warService.targetManor(db, war))) throw new ActivityError('no_manor');
      if (await warService.presence(db, war, 'defender')) throw new ActivityError('defenders');
      const res = await schedule(db, slime, { type: 'siege', warId: Number(war.id) }, WAR.siege.minutes);
      // Хозяину усадьбы — что её осаждают и когда удар (GDD §8.1.2, §6.3.3).
      const manor = await warService.targetManor(db, war);
      await realmService.notifyHouse(db, manor.house_id, 'war.siege_alarm', {
        name: escapeHtml(slimeLabel(slime)), house: await realmRepo.houseLabelParam(db, slime.house_id, { html: true }),
        min: intruders.etaMinutes(minutesToMs(WAR.siege.minutes)), ...coords.params(manor)
      });
      return res;
    });
  }

  /**
   * Мощёная дорога (GDD §3.9.10) с клетки слайма в сторону dir: op — build | repair | break.
   * Материалы берутся из сумки сразу; прервал — возвращаются.
   */
  async function startRoad(slimeId, op, dir) {
    if (!ROAD_OPS.includes(op) || !hex.DIRECTIONS[dir]) throw new ActivityError('no_road');
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await lockFreeSlime(db, slimeId);
      const reason = await roadService.check(db, slime, dir, op);
      if (reason) throw new ActivityError(reason);
      const cost = roadCost(op);
      const taken = await takeCost(db, slime, cost);
      const minutes = ROADS.minutes[op] * needs.durationMultiplier(slime.food_slots, now);
      const res = await schedule(db, slime, { type: 'road', op, dir, cost, taken }, minutes);
      if (op === 'break') await roadAlarm(db, slime, dir, 'road.alarm', { min: intruders.etaMinutes(minutesToMs(minutes)) });
      return res;
    });
  }

  /** Сообщить хозяевам дороги, что её ломают или сломали. */
  async function roadAlarm(db, slime, dir, key, params = {}) {
    const road = await roadsRepo.getRoad(db, slime, hex.neighbor(slime.q, slime.r, dir));
    for (const houseId of await roadService.interested(db, slime, road)) {
      await realmService.notifyHouse(db, houseId, key, {
        name: escapeHtml(slimeLabel(slime)), house: await realmRepo.houseLabelParam(db, slime.house_id, { html: true }), ...coords.params(slime), ...params
      }, { buttons: [] });
    }
  }

  /** Вернуть взятое на занятие, если оно не состоялось. */
  async function giveBackCost(db, slime, act) {
    for (const [k, n] of Object.entries(act.cost || {})) await items.giveBack(db, slime.id, k, act.taken?.[k], n);
  }

  /** Лечь спать «где придётся» (убежища — слой 7). */
  /** opts.napMinutes — Соня в самоиграйке спит и без усталости (GDD §3.5.7). */
  // ── Смена (GDD §3.14.2): работа на клетке постройки кругами по часу ────────────

  /** Начать смену: слайм нанят, стоит на клетке постройки, вдохновлён; усталость — до переутомления. */
  async function startShift(slimeId) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await lockFreeSlime(db, slimeId, { allowExhausted: true });
      if (Number(slime.fatigue) >= OVERWORK.max) throw new ActivityError('exhausted');
      let job = await jobService.jobOf(db, slime.id, now);
      if (job) job = (await jobService.rollDay(db, job, now)).job && job;
      if (!job) throw new ActivityError('no_job');
      if (Number(job.q) !== Number(slime.q) || Number(job.r) !== Number(slime.r)) throw new ActivityError('shift_not_here');
      if (!inspirationSim.isActive(slime, now)) throw new ActivityError('shift_no_inspiration');
      const rounds = Math.round(JOBS.shiftMinutes / JOBS.roundMinutes);
      return schedule(db, slime, {
        type: 'shift', jobId: Number(job.id), buildingId: Number(job.building_id), post: job.post, kind: job.kind,
        round: 0, rounds, worked: 0, paid: 0, debt: 0, failed: 0, done: {}
      }, JOBS.roundMinutes);
    });
  }

  /**
   * Обязанность одного круга (GDD §3.14.3): смотритель — городское дело по худшему показателю,
   * библиотекарь — очки науки хозяину, ремесленник — заказ хозяина, батрак — поле по сезону;
   * нечего делать — сторожит. k — доля сделанного (переутомление замедляет).
   * @returns {{ skill, success, done }}
   */
  async function dutyRound(db, slime, job, k, rng) {
    const b = await land.getBuilding(db, job.building_id);
    const post = jobService.postOf(b);
    const guard = (extra = {}) => ({ skill: 'guarding', success: true, done: { guarded: JOBS.roundMinutes, ...extra } });
    if (post?.extract) return extractRound(db, slime, b, post, k, rng);
    if (post?.process) return processRound(db, slime, b, post, k, rng);
    if (post?.yard) return yardRound(db, slime, job.building_id, post, k, rng);
    // Смотритель усадьбы (GDD §3.14.3): сторожит и с шансом находит медную монету.
    if (job.post === 'warden' && b.kind === 'manor') {
      const skill = await items.getSkill(db, slime.id, 'management');
      const found = rng.next() < extractionSim.stewardCoinChance(skill.practice) * k;
      if (found) await depositHere(db, b, STEWARD.coin, 1, 3); // монеты без природного качества — как из лута
      return { skill: 'management', success: true, done: { guarded: JOBS.roundMinutes, ...(found ? { coins: 1 } : {}) } };
    }
    if (post?.craft) {
      const recipe = RECIPES[job.order_recipe];
      if (!recipe || Number(job.order_left) <= 0) return guard({ noOrder: 1 });
      if (recipe.knowledge && !(await knowledgeService.has(db, b.house_id, recipe.knowledge))) return guard({ noOrder: 1 });
      const workshop = BUILDINGS[b.kind].workshop?.skill === recipe.skill ? BUILDINGS[b.kind].workshop : null;
      const L = await settlementService.sizeOf(db, b.territory_id);
      const per = recipe.minutes * (workshop?.speed || 1) * (1 - SETTLEMENT.bonus.craftSpeed * L);
      let n = Math.min(Number(job.order_left), Math.max(1, Math.floor((JOBS.roundMinutes * k) / per)));
      const need = (m) => Object.fromEntries(Object.entries(recipe.inputs).map(([t, q]) => [t, q * m]));
      while (n > 0 && !(await houseService.takeFromStorages(db, b.house_id, b.territory_id, need(n)))) n--;
      if (!n) return guard({ noMaterials: 1 });
      const skill = await items.getSkill(db, slime.id, recipe.skill);
      const bonus = workshop ? ((await knowledgeService.has(db, b.house_id, 'mastery')) ? SCIENCE.effects.masteryQuality : workshop.quality) : 0;
      for (let i = 0; i < n; i++) {
        const rarity = crafting.rollRarity(rng);
        const quality = Math.min(QUALITY_CAP, crafting.rollQuality(rng, skill.practice) + bonus);
        await jobService.deposit(db, b.house_id, b.territory_id, {
          typeKey: recipe.output, quantity: recipe.quantity || 1, rarity, quality,
          makerSlimeId: slime.id, makerName: slime.name, durability: equipment.fullDurability(recipe.output, quality)
        });
      }
      await db.query('UPDATE jobs SET order_left = GREATEST(0, order_left - $2) WHERE id = $1', [job.id, n]);
      return { skill: recipe.skill, success: true, done: { crafted: { [recipe.output]: n * (recipe.quantity || 1) } } };
    }
    if (job.post === 'mayor') {
      const state = b.state || {};
      const role = Object.entries(SETTLEMENT.roles)
        .sort(([, x], [, y]) => (Number(state[y.metric]) || 0) - (Number(state[x.metric]) || 0))[0][0];
      const { skill } = SETTLEMENT.roles[role];
      const row = await items.getSkill(db, slime.id, skill);
      const res = await settlementService.work(db, b.id, role, Number(row.practice) * k);
      return { skill, success: Boolean(res), done: res ? { [res.metric]: res.cut } : {} };
    }
    if (job.post === 'librarian' && b.state?.target) {
      const skill = await items.getSkill(db, slime.id, 'scholarship');
      const L = await settlementService.sizeOf(db, b.territory_id);
      const points = Math.floor((SCIENCE.research.base + Math.floor(skill.practice * SCIENCE.research.perPractice) + SETTLEMENT.bonus.research * L) * k);
      const res = points > 0 ? await knowledgeService.addPoints(db, b.house_id, b.state.target, points, clock.now()) : null;
      return { skill: 'scholarship', success: Boolean(res), done: res ? { science: points } : {} };
    }
    return { skill: 'guarding', success: true, done: { guarded: JOBS.roundMinutes } };
  }

  /**
   * Положить на склад самой постройки (добытое); монета смотрителя — в казну рода (GDD §4.4.1);
   * не влезло — houseService.income (свой склад территории или слайму сверх сумки).
   */
  async function depositHere(db, b, typeKey, quantity, quality) {
    if (treasury.isCoin(typeKey)) return houseService.income(db, b.house_id, b.territory_id, typeKey, quantity, quality);
    const content = await houseService.listStorage(db, b.id);
    const fits = content.some((i) => i.type_key === typeKey)
      || new Set(content.map((i) => i.type_key)).size < (await houseService.storageSlots(db, b));
    if (fits) return houseService.addToContainer(db, 'storage', b.id, typeKey, quantity, quality);
    return houseService.income(db, b.house_id, b.territory_id, typeKey, quantity, quality);
  }

  /**
   * Круг работника добывающей постройки (GDD §3.9.4): одна попытка, шанс как у ручной добычи;
   * удача — единица на грейд выше природного, из запаса территории на склад постройки.
   * Не сезон или запас истощён — сторожит.
   */
  async function extractRound(db, slime, b, post, k, rng) {
    const { resource, item } = BUILDINGS[b.kind].extract;
    const guard = (extra) => ({ skill: 'guarding', success: true, done: { guarded: JOBS.roundMinutes, ...extra } });
    const now = clock.now();
    if (resource !== GAME.resource && !worldSim.effectsAt(now).inSeason(resource)) return guard({ outOfSeason: 1 });
    const cell = await world.getCellInfo(db, b.q, b.r);
    const reserve = cell?.territory_id ? await reserves.lockReserve(db, cell.territory_id, resource) : null;
    if (reserve && reserve.amount <= 0) return guard({ depleted: 1 });
    const skill = await items.getSkill(db, slime.id, post.skill);
    const roll = extractionSim.rollExtraction(rng, skill.practice, k, worldSim.scarcity(reserve).fail);
    if (!roll.success) return { skill: post.skill, success: false, done: { missed: 1 } };
    await worldService.takeFromReserve(db, cell, resource, 1, now);
    await depositHere(db, b, item, 1, roll.quality);
    return { skill: post.skill, success: true, done: { extracted: { [item]: 1 }, extractedQ: { [roll.quality]: 1 } } };
  }

  /**
   * Круг работника перерабатывающей постройки (GDD §3.9.9): одна попытка из сырья на складе самой
   * постройки, недостающее — с других складов рода; продукция — туда же. Неудача сырьё не тратит; сырья нет — сторожит.
   */
  async function processRound(db, slime, b, post, k, rng) {
    const { inputs, output, byInputQuality, perQuality } = processingSim.processOf(b);
    // Сырьё — со склада постройки, недостающее — с других складов рода.
    const noRaw = { skill: 'guarding', success: true, done: { guarded: JOBS.roundMinutes, noRaw: 1 } };
    if (!(await houseService.takeProcessInputs(db, b, inputs, {}, { check: true }))) return noRaw;
    const skill = await items.getSkill(db, slime.id, post.skill);
    const roll = processingSim.rollProcessing(rng, skill.practice, k);
    if (!roll.success) return { skill: post.skill, success: false, done: { misfired: 1 } };
    const taken = {};
    const got = await houseService.takeProcessInputs(db, b, inputs, taken);
    if (!got) return noRaw; // сырьё забрали в этот миг
    const fetched = got.fetched ? { fetchedRaw: 1 } : {};
    const n = byInputQuality ? processingSim.yieldByQuality(taken, perQuality) : 1; // монеты — по качеству слитка и дерева, ×3
    if (ITEM_TYPES[output]?.kind === 'gear') {
      // Кузница и ткацкая: изделие с прочностью, редкостью и подписью мастера — на склад самой постройки.
      await jobService.insertProduct(db, b.id, {
        typeKey: output, quality: roll.quality, rarity: crafting.rollRarity(rng),
        makerSlimeId: slime.id, makerName: slime.name, durability: equipment.fullDurability(output, roll.quality)
      });
    } else await depositHere(db, b, output, n, roll.quality);
    return { skill: post.skill, success: true, done: { crafted: { [output]: n }, ...fetched } };
  }

  /**
   * Круг работника фермерской постройки (GDD §3.9.11): батрак жнёт спелое, сеет и поливает в жару; пастух и
   * птичник кормят, собирают продукцию и забивают лишних. Зерно — со склада постройки, всё собранное — туда же.
   * Делать нечего — сторожит.
   */
  async function yardRound(db, slime, buildingId, post, k, rng) {
    const now = clock.now();
    const b = await land.getBuilding(db, buildingId, { forUpdate: true });
    let yard = husbandrySim.yardOf(b, now);
    const guard = (extra) => ({ skill: 'guarding', success: true, done: { guarded: JOBS.roundMinutes, ...extra } });
    if (!yard) return guard({});
    const { practice: p } = await items.getSkill(db, slime.id, post.skill);
    const animal = husbandrySim.animalOf(b);
    const done = {};
    const idle = {};
    const stock = async () => {
      const have = {};
      for (const i of await houseService.listStorage(db, b.id)) have[i.type_key] = (have[i.type_key] || 0) + i.quantity;
      return have;
    };
    const fromStorage = (g, n) => houseService.takeItemsFrom(db, [b.id], { [g]: n }, {});
    const put = async (type, n) => {
      const byQ = {};
      for (let i = 0; i < n; i++) { const q = extractionSim.rollQuality(rng, EXTRACTION.quality); byQ[q] = (byQ[q] || 0) + 1; }
      for (const [q, m] of Object.entries(byQ)) await depositHere(db, b, type, m, Number(q));
      return n;
    };
    const take = async (op) => {
      const r = await gatherYard(b, yard, op, { put, random: () => rng.next(), practice: Number(p) * k });
      yard = r.yard;
      done.reaped = done.reaped || {};
      for (const [t, n] of Object.entries(r.got)) done.reaped[t] = (done.reaped[t] || 0) + n;
    };
    const can = (op) => !husbandrySim.refusal(b, yard, op, now);
    if (!animal) {
      if (can('harvest')) await take('harvest');
      if (can('sow')) {
        const have = await stock();
        if (GRAINS.reduce((n, g) => n + (have[g] || 0), 0) >= FIELD.seeds) {
          done.sown = grainCount(await takeGrain(have, FIELD.seeds, fromStorage));
          yard = { ...yard, crop: husbandrySim.sow(now) };
        } else idle.noSeeds = 1;
      }
      if (worldSim.weatherAt(now).key === 'heat' && can('water')) { yard = { ...yard, crop: husbandrySim.water(yard.crop, now) }; done.watered = 1; }
    } else {
      if (ANIMALS[animal].goods && can('collect')) await take('collect');
      if (yard.heads > husbandrySim.keepOf(b) && can('slaughter')) { await take('slaughter'); done.slaughtered = 1; }
      // В кормушке держит запас на сутки — столько, сколько стадо съест.
      const day = Math.ceil(yard.heads * ANIMALS[animal].feed);
      const lack = husbandrySim.needsFeed(animal, worldSim.seasonAt(now).key) ? Math.ceil(day - yard.trough) : 0;
      if (lack > 0) {
        const fed = grainCount(await takeGrain(await stock(), lack, fromStorage));
        if (fed) { yard = { ...yard, trough: yard.trough + fed }; done.fed = fed; } else if (yard.trough < day / 24) idle.noFeed = 1;
      }
    }
    await husbandry.save(db, b.id, yard);
    return Object.keys(done).length ? { skill: post.skill, success: true, done: { ...done, ...idle } } : guard(idle);
  }

  /** Итог смены — одним сообщением (GDD §3.14.7): что сделано, оклад или долг, норма суток. */
  async function shiftSummary(db, slime, act, { key, job }) {
    const lines = [];
    const d = act.done || {};
    if (d.extracted) {
      const q = Object.entries(d.extractedQ || {}).sort(([a], [b]) => a - b).map(([quality, n]) => `${QUALITY_ICON[quality]}${n}`).join(' ');
      lines.push({ key: 'job.line_extracted', params: { q }, lists: { list: Object.entries(d.extracted).map(([typeKey, quantity]) => ({ typeKey, quantity })) } });
    }
    if (d.missed) lines.push({ key: 'job.line_missed', params: { n: d.missed } });
    if (d.outOfSeason) lines.push({ key: 'job.line_out_of_season' });
    if (d.depleted) lines.push({ key: 'job.line_depleted' });
    if (d.coins) lines.push({ key: 'job.line_coins', params: { n: d.coins }, keys: { coin: `item.${STEWARD.coin}` } });
    if (d.filth || d.disease || d.crime) lines.push({ key: 'job.line_mayor', params: { filth: d.filth || 0, disease: d.disease || 0, crime: d.crime || 0 } });
    if (d.science) lines.push({ key: 'job.line_science', params: { points: d.science } });
    // Отчеканенное (GDD §3.9.9) — в казну рода, прочее — на склад.
    const made = Object.entries(d.crafted || {}).map(([typeKey, quantity]) => ({ typeKey, quantity }));
    const [minted, crafted] = [made.filter((x) => treasury.isCoin(x.typeKey)), made.filter((x) => !treasury.isCoin(x.typeKey))];
    if (crafted.length) lines.push({ key: 'job.line_crafted', lists: { list: crafted } });
    if (minted.length) lines.push({ key: 'job.line_minted', lists: { list: minted } });
    if (d.sown) lines.push({ key: 'job.line_sown', params: { n: d.sown } });
    if (d.watered) lines.push({ key: 'job.line_watered' });
    if (d.reaped && Object.keys(d.reaped).length) lines.push({ key: 'job.line_reaped', lists: { list: Object.entries(d.reaped).map(([typeKey, quantity]) => ({ typeKey, quantity })) } });
    if (d.slaughtered) lines.push({ key: 'job.line_slaughtered', params: { n: d.slaughtered } });
    if (d.fed) lines.push({ key: 'job.line_fed', params: { n: d.fed } });
    if (d.noFeed) lines.push({ key: 'job.line_no_feed' });
    if (d.noOrder) lines.push({ key: 'job.line_no_order' });
    if (d.noMaterials) lines.push({ key: 'job.line_no_materials' });
    if (d.misfired) lines.push({ key: 'job.line_misfired', params: { n: d.misfired } });
    if (d.fetchedRaw) lines.push({ key: 'job.line_fetched_raw' });
    if (d.noRaw) lines.push({ key: 'job.line_no_raw' });
    if (d.noSeeds) lines.push({ key: 'job.line_no_seeds' });
    if (d.guarded) lines.push({ key: 'job.line_guarded', params: { hours: Math.round(d.guarded / 60) } });
    if (act.failed) lines.push({ key: 'job.line_failed', params: { n: act.failed } });
    if (act.paid) lines.push({ key: 'job.line_paid', params: { n: act.paid }, keys: { coin: `item.${job?.salary_coin || 'coin_copper'}` } });
    if (act.debt) lines.push({ key: 'job.line_debt', params: { n: act.debt }, keys: { coin: `item.${job?.salary_coin || 'coin_copper'}` } });
    const fresh = job && await require('../repositories/jobs').getJob(db, job.id);
    if (fresh) lines.push({ key: 'job.line_quota', params: { day: Math.floor(Number(fresh.day_minutes) / 60), quota: JOBS.quotaMinutes / 60 } });
    // Самоиграйка: шутка характера на смене — та же, что в сводке (GDD §3.14.6).
    const temperament = slime.temperament || 'glutton';
    const joke = slime.autoplay_since && !slime.afk
      ? { key: `journal.autoplay_work_${temperament}`, fallback: 'journal.autoplay_work', i: Math.floor(Math.random() * 1e6) } : undefined;
    if (joke) lines.push({ key: 'job.line_joke' });
    await notify(db, slime, key, { hours: Math.round(act.worked / 60 * 10) / 10 }, {
      keys: { post: `job.post_${act.post}`, building: `building.${act.kind}`, kind: `building.${act.kind}` }, lines, joke,
      buttons: key === 'job.shift_done' ? [{ key: 'job.btn_shift_again', data: 'j:shift' }] : undefined
    });
    // Хозяину — в сводку рода (GDD §3.14.7): кто, сколько отработал, что сделал, сколько оплачено.
    if (job && act.worked > 0) {
      await events.addJournalEntry(db, {
        houseId: job.house_id, slimeId: slime.id, type: 'job.worked',
        params: {
          name: slime.name, post: act.post, minutes: act.worked, paid: act.paid || 0, debt: act.debt || 0,
          coin: job.salary_coin || 'coin_copper', crafted: act.done?.crafted || {}, collapsed: key === 'job.shift_collapsed',
          // Добыто работником добывающей постройки и монеты смотрителя (GDD §3.9.4, §3.14.3).
          extracted: { ...(act.done?.extracted || {}), ...(act.done?.reaped || {}), ...(act.done?.coins ? { [STEWARD.coin]: act.done.coins } : {}) }
        }
      });
    }
  }

  /** Засчитать отработанное (норма и оклад) — круг или его часть при «Стопе». */
  async function creditShift(db, slime, job, act, minutes) {
    if (!job || minutes <= 0) return act;
    await jobService.credit(db, job, minutes, clock.now());
    const pay = await jobService.pay(db, job, slime, minutes, act.worked || 0);
    return { ...act, worked: act.worked + minutes, paid: act.paid + pay.paid, debt: pay.debt };
  }

  /** Поесть между кругами смены: пустой слот сытости и есть что съесть — лучшее (реакция «Несвежая еда»). */
  async function eatBetweenRounds(db, slime, now) {
    if (needs.activeSlots(slime.food_slots, now).length >= FOOD.slots) return null;
    const reactions = behaviorSim.normalizeBehavior(slime.behavior).reactions;
    const food = behaviorSim.bestFood(await items.listInventory(db, slime.id), slime.food_slots, now, reactions);
    return food ? eatItem(db, slime, food, now) : null;
  }

  async function shiftRound(db, slime, act) {
    const now = clock.now();
    const job = await jobService.jobOf(db, slime.id, now);
    const here = job && Number(job.id) === act.jobId && Number(job.q) === Number(slime.q) && Number(job.r) === Number(slime.r);
    if (!here || !inspirationSim.isActive(slime, now)) {
      await finish(db, slime);
      await shiftSummary(db, slime, act, { key: 'job.shift_lost', job });
      return 'done';
    }
    // Переутомление (GDD §3.14.5): медленнее, провал круга, здоровье не восстанавливается.
    const over = needs.isOverworked(slime.fatigue);
    let next = { ...act };
    if (over && rngFor(slime.activity_event_id).next() < OVERWORK.failChance) {
      next.failed = (next.failed || 0) + 1;
    } else {
      const r = await dutyRound(db, slime, job, over ? 1 / (1 + OVERWORK.slowdown) : 1, rngFor(slime.activity_event_id));
      await applySkill(db, slime, r.skill, r.success, now);
      const done = { ...next.done };
      for (const [k, v] of Object.entries(r.done)) {
        if (v && typeof v === 'object') {
          done[k] = { ...(done[k] || {}) };
          for (const [t, n] of Object.entries(v)) done[k][t] = (done[k][t] || 0) + n;
        } else {
          done[k] = (done[k] || 0) + v;
        }
      }
      next.done = done;
    }
    const fatigue = needs.fatigueAfter(slime.fatigue, 'work', act.minutes * worldSim.effectsAt(now).fatigueMultiplier, OVERWORK.max);
    await players.updateSlimeNeeds(db, slime.id, { fatigue, ...(over ? { hp: slime.hp, hp_at: now } : {}) });
    next = await creditShift(db, slime, job, next, act.minutes);
    slime = { ...slime, fatigue };
    // Усталость на пределе — валится с ног: смена прервана, сон где стоит, без отдыха.
    if (fatigue >= OVERWORK.max) {
      await shiftSummary(db, slime, next, { key: 'job.shift_collapsed', job });
      const v = vitalsAt(slime, now);
      await players.updateSlimeNeeds(db, slime.id, { hp: over ? slime.hp : v.hp, hp_at: now, stamina: v.stamina, stamina_at: now });
      await schedule(db, slime, { type: 'sleep', shelter: false }, needs.sleepMinutes(fatigue));
      await players.setWearyAt(db, slime.id, null);
      return 'done';
    }
    if (next.round + 1 < next.rounds) {
      // Между кругами АФК и самоиграйка едят из сумки, если слот пуст (GDD §3.14.6).
      if (isAuto(slime)) await eatBetweenRounds(db, slime, now);
      await schedule(db, slime, { ...next, round: next.round + 1 }, JOBS.roundMinutes);
      return 'done';
    }
    await finish(db, slime);
    await shiftSummary(db, slime, next, { key: 'job.shift_done', job });
    return 'done';
  }

  async function startSleep(slimeId, { napMinutes = 0 } = {}) {
    return database.transaction(async (db) => {
      const slime = await lockFreeSlime(db, slimeId, { allowExhausted: true });
      if (Number(slime.fatigue) <= 0 && !napMinutes) throw new ActivityError('not_tired');
      // В своём убежище (стоя на его клетке) сон быстрее и даёт отдых (GDD §3.5.1; слой 7b).
      return bedService.beginSleep(db, slime, clock.now(), { napMinutes });
    });
  }

  /** Съесть предмет из инвентаря — мгновенно, можно и в усталости, и во время пути. */
  async function eat(slimeId, itemId) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (!slime) throw new ActivityError('not_found');
      if (slime.state === 'dead') throw new ActivityError('dead');
      const inv = await items.listInventory(db, slime.id);
      const item = inv.find((i) => String(i.id) === String(itemId));
      if (!item) throw new ActivityError('not_food');
      const res = await eatItem(db, slime, item, now);
      await tutorial.completeForSlime(db, slime.id, 'eat', { now }); // путь новичка: съел с руки (GDD §9.2)
      return res;
    });
  }

  /** Съесть предмет (в транзакции вызывающего, слайм заблокирован): сытость или отравление. */
  /** «Поесть со склада» (GDD §3.5.3): порция прямо со своего склада на клетке, минуя сумку. */
  async function eatFromStorage(slimeId, itemId) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (!slime) throw new ActivityError('not_found');
      if (slime.state === 'dead') throw new ActivityError('dead');
      const ids = (await houseService.storagesHere(db, slime)).filter((b) => !houseService.storageOnly(b)).map((b) => Number(b.id));
      const { rows: [item] } = await db.query(
        "SELECT * FROM items WHERE id = $1 AND container_type = 'storage' AND container_id = ANY($2::bigint[]) FOR UPDATE", [itemId, ids]
      );
      if (!item) throw new ActivityError('not_food');
      return eatItem(db, slime, item, now, async () => {
        if (Number(item.quantity) > 1) await db.query('UPDATE items SET quantity = quantity - 1 WHERE id = $1', [item.id]);
        else await db.query('DELETE FROM items WHERE id = $1', [item.id]);
      });
    });
  }

  async function eatItem(db, slime, item, now, take = () => items.takeOneById(db, slime.id, item.id)) {
    {
      // Во сне слайм не ест (GDD §3.5.1) — ни сам, ни с руки игрока.
      if (slime.activity?.type === 'sleep') throw new ActivityError('sleeping');
      const refusal = needs.eatRefusal(slime.food_slots, item.type_key, now);
      if (refusal) throw new ActivityError(refusal);
      await take();
      // Выносливость и здоровье фиксируем на «сейчас» до смены максимума.
      const v = vitalsAt(slime, now);
      // Иначе время при полном здоровье задним числом засчитывалось бы к новому максимуму (баг
      // 2026-12-16: «у одних ❤️ после еды растёт, у других нет»). На переутомлении здоровье не растёт.
      const hp = slime.activity?.type === 'shift' && needs.isOverworked(slime.fatigue) ? Number(slime.hp) : v.hp;
      // Несвежая еда (GDD §3.5.2): шанс отравления по качеству; «Здоровье» снижает его.
      const health = await items.getSkill(db, slime.id, FOOD_POISON.skill);
      const rng = rngFor((now.getTime() ^ Number(slime.id) * 7919) >>> 0);
      const poisoned = Boolean(FOOD_POISON.kinds[item.type_key]) && rng.next() < needs.poisonChance(item.quality, health.practice, item.type_key);
      // Обычно «своё» отравление еды, с шансом 10 % — случайное другое (GDD §3.5.2).
      const kind = poisoned ? needs.rollPoisonKind(rng, item.type_key) : null;
      if (!poisoned) {
        const slots = needs.eat(slime.food_slots, item.type_key, now, item.quality);
        // Сок и пиво (GDD §3.5.2) доливают здоровье или выносливость до нового максимума; прочая еда их не меняет.
        const { restore, temperament: changes } = FOODS[item.type_key];
        const full = restore ? { [restore]: needs.maxStats(slots, now)[restore] } : {};
        await players.updateSlimeNeeds(db, slime.id, { food_slots: slots, hp, hp_at: now, stamina: v.stamina, stamina_at: now, ...full });
        if (!changes) return { food: item.type_key, ...(restore ? { restored: restore } : {}) };
        // Травяной чай (GDD §3.5.7): характер — другой случайный.
        const temperament = anotherTemperament(rng, slime.temperament);
        await db.query('UPDATE slimes SET temperament = $2 WHERE id = $1', [slime.id, temperament]);
        const { house_id: houseId } = await players.getSlimeOwner(db, slime.id);
        await events.addJournalEntry(db, { houseId, slimeId: slime.id, type: 'temperament.changed', params: { from: slime.temperament || 'glutton', to: temperament } });
        return { food: item.type_key, temperament };
      }
      const patch = { food_slots: needs.eat(slime.food_slots, item.type_key, now, item.quality, kind.key), hp, hp_at: now, stamina: v.stamina, stamina_at: now };
      if (kind.fatigue) patch.fatigue = Math.min(FATIGUE.max, Number(slime.fatigue) + kind.fatigue);
      if (kind.hp) patch.hp = Math.max(1, hp + kind.hp);
      if (kind.staminaZero) patch.stamina = 0;
      if (kind.hpRegen) {
        const until = new Date(now.getTime() + FOOD_POISON.slotMinutes * 60000);
        patch.sick_until = slime.sick_until && new Date(slime.sick_until) > until ? slime.sick_until : until;
      }
      await players.updateSlimeNeeds(db, slime.id, patch);
      // Переболел — «Здоровье» растёт (GDD §5).
      await applySkill(db, slime, FOOD_POISON.skill, true, now);
      const owner = await players.getSlimeOwner(db, slime.id);
      await events.addJournalEntry(db, {
        houseId: owner.house_id, slimeId: slime.id, type: 'food.poisoned', params: { food: item.type_key, poison: kind.key }
      });
      return { food: item.type_key, poison: kind.key };
    }
  }

  /**
   * Грибной плутала (GDD §3.5.7) съедает гриб сырым: сытости нет, с шансом visionChance — «Грибные видения».
   * Только самоиграйка: игрок сырыми грибами не кормит. @returns {{ visions: boolean }}
   */
  async function eatRaw(slimeId, itemId) {
    const { resource, visionChance } = TEMPERAMENTS.rambler;
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (!slime) throw new ActivityError('not_found');
      if (slime.state === 'dead') throw new ActivityError('dead');
      if (slime.activity || !slime.autoplay_since) throw new ActivityError('busy');
      const item = (await items.listInventory(db, slime.id)).find((i) => String(i.id) === String(itemId) && i.type_key === resource);
      if (!item) throw new ActivityError('not_food');
      await items.takeOneById(db, slime.id, item.id);
      const health = await items.getSkill(db, slime.id, FOOD_POISON.skill);
      const rng = rngFor((now.getTime() ^ Number(slime.id) * 7919) >>> 0);
      const visions = rng.next() < visionChance * needs.healthFactor(health.practice);
      if (visions) {
        const v = vitalsAt(slime, now); // здоровье — на «сейчас» до смены слотов, как у обычной еды
        await players.updateSlimeNeeds(db, slime.id, {
          food_slots: needs.eat(slime.food_slots, resource, now, item.quality, 'visions'), hp: v.hp, hp_at: now, stamina: 0, stamina_at: now
        });
        await applySkill(db, slime, FOOD_POISON.skill, true, now); // переболел — «Здоровье» растёт
      }
      await events.addJournalEntry(db, {
        houseId: slime.house_id, slimeId: slime.id, type: visions ? 'autoplay.visions' : 'autoplay.raw',
        params: { item: resource, ...(visions ? { poison: 'visions' } : {}) }
      });
      return { visions };
    });
  }

  /** Прервать текущее занятие (не путь — путь останавливает movementService). */
  async function stop(slimeId) {
    return database.transaction(async (db) => {
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      // Путь останавливает movementService; бой и гибель кнопкой «Стоп» не прерываются.
      if (!slime?.activity || ['move', 'fight', 'pvp', 'dead'].includes(slime.activity.type)) return false;
      return interrupt(db, slime);
    });
  }

  /**
   * Прервать занятие (в транзакции вызывающего, слайм заблокирован): вернуть взятое на него,
   * учесть прерванный сон. Используют «Стоп» и нападение на слайма (слой 8c).
   */
  async function interrupt(db, slime) {
    {
      await events.cancelEvent(db, slime.activity_event_id);
      if (slime.activity.type === 'craft') {
        for (const [typeKey, n] of Object.entries(RECIPES[slime.activity.recipe]?.inputs || {})) {
          await items.giveBack(db, slime.id, typeKey, slime.activity.taken?.[typeKey], n);
        }
      }
      if (slime.activity.type === 'farm' && slime.activity.grain) {
        for (const [g, x] of Object.entries(slime.activity.grain)) await items.giveBack(db, slime.id, g, x.parts, x.n);
      }
      if (slime.activity.type === 'book') {
        const a = slime.activity;
        if (a.op === 'read') await bookService.addBook(db, slime.id, { skill: a.skill, milestone: a.milestone, author: a.author, copyist: a.copyist || null });
        else for (const [k, n] of Object.entries(a.cost || {})) await items.giveBack(db, slime.id, k, a.taken?.[k], n);
      }
      if (slime.activity.type === 'road') await giveBackCost(db, slime, slime.activity);
      if (slime.activity.type === 'repair') {
        await items.giveBack(db, slime.id, slime.activity.material, slime.activity.taken, slime.activity.cost);
      }
      if (slime.activity.type === 'shift') {
        // Ушёл со смены — засчитано отработанное в этом круге (норма и оклад), итог — одним сообщением.
        const part = Math.max(0, Math.floor((clock.now() - new Date(slime.activity.started_at)) / minutesToMs(1)));
        const job = await jobService.jobOf(db, slime.id, clock.now());
        const act = await creditShift(db, slime, job, slime.activity, Math.min(part, slime.activity.minutes));
        if (act.worked > 0) await shiftSummary(db, slime, act, { key: 'job.shift_stopped', job });
      }
      if (slime.activity.type === 'sleep') {
        // Прерванный сон снимает усталость пропорционально проспанному.
        const slept = Math.max(0, (clock.now() - new Date(slime.activity.started_at)) / minutesToMs(1));
        const fatigue = Math.max(0, Number(slime.fatigue) - slept * (Number(slime.fatigue) / slime.activity.minutes));
        const v = vitalsAt(slime, clock.now()); // проспанное время — с удвоенным восстановлением
        await players.updateSlimeNeeds(db, slime.id, { fatigue, hp: v.hp, hp_at: clock.now(), stamina: v.stamina, stamina_at: clock.now() });
      }
      await players.updateSlimeState(db, slime.id, { q: slime.q, r: slime.r, activity: null, activityEventId: null });
      return true;
    }
  }

  async function notify(db, slime, key, params = {}, extra = {}) {
    const owner = await players.getSlimeOwner(db, slime.id);
    if (isAuto(slime) && AFK_SILENT.has(key)) return owner; // АФК и самоиграйка — без мелких сообщений
    await events.enqueueMessage(db, {
      chatId: owner.user_id,
      payload: { key, slimeId: slime.id, params: { name: slime.name, ...params }, ...extra }
    });
    return owner;
  }

  async function applySkill(db, slime, skill, success, now) {
    const before = await items.getSkill(db, slime.id, skill);
    // Освоение — только ручными действиями (GDD §3.4.2): в АФК практика растёт, освоение — нет.
    const after = skills.applyAction(before, { success, manual: !isAuto(slime), now, multiplier: houseService.restMultiplier(slime, now) });
    await items.saveSkill(db, slime.id, skill, after, now);
    await worldFeed.onSkillProgress(db, slime, skill, before, after); // первым в мире на вехе — в летопись
    return after;
  }

  /**
   * Обработчик события `slime.activity` (в транзакции планировщика).
   * @returns {'done'|'cancelled'}
   */
  async function handleActivityEvent(db, event) {
    const now = clock.now();
    let slime = await players.getSlime(db, event.payload.slimeId, { forUpdate: true }); // let: Рыбак в реке — усталость меняется по ходу
    if (!slime || String(slime.activity_event_id) !== String(event.id) || !slime.activity) return 'cancelled';
    const act = slime.activity;
    const rng = rngFor(event.id);
    const owner = await players.getSlimeOwner(db, slime.id);

    if (act.type === 'gather') {
      const g = GATHERABLES[act.resource];
      const skill = await items.getSkill(db, slime.id, g.skill);
      const roll = gathering.rollGather(rng, skill.practice, act.scarceFail || 0);
      const fx = worldSim.effectsAt(now);
      const wanted = roll.success ? worldSim.seasonalYield(roll.quantity, fx.yieldMultiplier(act.resource), rng.next) : 0;
      let quantity = wanted;
      let full = false;
      let exhausted = null;
      if (roll.success) {
        const inv = await items.listInventory(db, slime.id);
        const limits = await items.inventoryLimits(db, slime.id);
        while (!act.overfill && quantity > 0 && gathering.inventoryFits(inv, act.resource, quantity, limits)) quantity -= 1;
        full = quantity < wanted;
        // Запас территории: забрать добытое; кончился — истощение и рейд-босс (слой 6).
        const cell = await world.getCellInfo(db, slime.q, slime.r);
        exhausted = await worldService.takeFromReserve(db, cell, act.resource, quantity, now);
        quantity = exhausted.taken;
        let taxed = null;
        // Налог с добычи на земле вассала — господину (GDD §3.8.4; слой 9a).
        if (quantity > 0 && cell.territory_id) {
          const t = await land.getTerritory(db, cell.territory_id);
          const tax = await realmService.taxOn(db, t, slime.house_id, quantity, rng.next);
          if (tax) taxed = { liegeId: tax.liegeId, territoryId: t.id, n: tax.tax };
        }
        // Качество — по единице (GDD §3.13.3): в Междуречье 90 % ⚪, 9 % 🟢, 1 % 🔵. Налог — с худших.
        let parts = gathering.rollNaturalQuality(rng, quantity);
        if (taxed) {
          const split = gathering.splitParts(parts, taxed.n);
          parts = split.rest;
          for (const p of split.taken) await houseService.income(db, taxed.liegeId, taxed.territoryId, act.resource, p.quantity, p.quality);
          quantity -= taxed.n;
        }
        // Рыбак-неудачник в самоиграйке (GDD §3.5.7): вместо рыбы — хлам; изредка — в реку.
        const fisher = slime.autoplay_since && slime.temperament === 'fisher' && act.resource === 'fish' ? TEMPERAMENTS.fisher : null;
        if (fisher && rng.next() < fisher.riverChance) {
          await players.updateSlimeNeeds(db, slime.id, { fatigue: Math.min(FATIGUE.max, Number(slime.fatigue) + fisher.riverFatigue) });
          slime = { ...slime, fatigue: Math.min(FATIGUE.max, Number(slime.fatigue) + fisher.riverFatigue) };
          await events.addJournalEntry(db, { houseId: slime.house_id, slimeId: slime.id, type: 'autoplay.river', params: {} });
        }
        if (fisher && quantity > 0 && rng.next() < fisher.junkChance) {
          const junk = JUNK.fisher[Math.floor(rng.next() * JUNK.fisher.length)];
          await items.addToInventory(db, slime.id, { typeKey: junk, quantity: 1, quality: 1 });
          await events.addJournalEntry(db, { houseId: slime.house_id, slimeId: slime.id, type: 'autoplay.junk', params: { item: junk } });
          parts = [];
          quantity = 0;
        }
        for (const p of parts) await items.addToInventory(db, slime.id, { typeKey: act.resource, quantity: p.quantity, quality: p.quality });
      }
      const after = await applySkill(db, slime, g.skill, roll.success, now);
      const worn = equipment.itemsWornBy(await items.listEquipped(db, slime.id), { gatherSkill: g.skill });
      await gearService.wear(db, slime, worn, equipment.gatherWear(act.minutes));
      const stamina = staminaOf(slime, now) - (g.heavy && act.staminaEnough ? GATHER_RULES.heavyStaminaCost : 0);
      await players.updateSlimeNeeds(db, slime.id, {
        fatigue: needs.fatigueAfter(slime.fatigue, 'work', act.minutes * fx.fatigueMultiplier), stamina: Math.max(0, stamina), stamina_at: now
      });
      await events.addJournalEntry(db, {
        houseId: owner.house_id, slimeId: slime.id, type: roll.success ? 'gather.success' : 'gather.fail',
        params: { resource: act.resource, quantity }
      });
      await finish(db, slime);
      const kind = roll.success ? 'gather_success' : 'gather_fail';
      // Запас на исходе — предупредить, пока рейд-босс не проснулся (GDD §3.6.1).
      const lines = exhausted?.left != null && worldSim.reserveRunsOut(exhausted.left, exhausted.max)
        ? [{ key: 'world.reserve_low', params: { n: worldSim.approxReserve(exhausted.left), max: exhausted.max }, keys: { resource: `item.${act.resource}`, boss: `monster.${worldSim.raidBossFor(act.resource, false).key}` } }]
        : undefined;
      await notify(db, slime, roll.success ? 'gather.success' : 'gather.fail', { quantity }, {
        ...(lines ? { lines } : {}),
        keys: { resource: `item.${act.resource}`, item: `item.${act.resource}`, skill: `skill.${g.skill}` },
        // Своя шутка у каждого ресурса — те же, что в сводке (journal.gather_*_<ресурс>).
        joke: { key: `journal.${kind}_${act.resource}`, fallback: `journal.${kind}`, i: Math.floor(Math.random() * 1e6) },
        buttons: [{ key: 'action.btn_again', data: `a:ga:${act.resource}` }]
      });
      await afterSkillNotes(db, slime, g.skill, after, { full });
      // Путь новичка (GDD §9.2): первый удачный сбор — вручную (самоиграйка за игрока шаг не закрывает).
      if (roll.success && !isAuto(slime)) await tutorial.completeForSlime(db, slime.id, 'gather', { now });
      if (exhausted?.depleted) {
        await notify(db, slime, 'gather.depleted', {}, { keys: { resource: `item.${act.resource}` } });
      }
      // Истощил запас и разбудил рейд-босса — в журнал, для сводки рода.
      if (exhausted?.boss) {
        await events.addJournalEntry(db, {
          houseId: owner.house_id, slimeId: slime.id, type: 'world.depleted', params: { resource: act.resource, boss: exhausted.boss.boss_key }
        });
      }
      return 'done';
    }

    if (act.type === 'craft') {
      const recipe = RECIPES[act.recipe];
      if (!recipe) return 'done'; // рецепт убран из игры (чеканка, GDD §4.1) — занятие просто кончается
      const skill = await items.getSkill(db, slime.id, recipe.skill);
      if (act.tinker && rng.next() < TEMPERAMENTS.inventor.boomChance) {
        // «Бабах!» (GDD §3.5.7): материалы сгорели, блюда нет, слайм закопчён и устал.
        await applySkill(db, slime, recipe.skill, false, now);
        await players.updateSlimeNeeds(db, slime.id, { fatigue: Math.min(FATIGUE.max, Number(slime.fatigue) + TEMPERAMENTS.inventor.boomFatigue) });
        await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'autoplay.boom', params: { recipe: act.recipe } });
        await finish(db, slime);
        return 'done';
      }
      const inventBonus = act.tinker ? 1 : 0; // удачный опыт Изобретателя — на ступень лучше
      const quality = Math.min(QUALITY_CAP, crafting.rollQuality(rng, skill.practice) + (act.qualityBonus || 0) + inventBonus); // выше 🔵 пока не даём (GDD §3.13.3)
      if (act.tinker) await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'autoplay.invent', params: { recipe: act.recipe } });
      const rarity = crafting.rollRarity(rng);
      const product = { typeKey: recipe.output, quality, rarity, makerSlimeId: slime.id, makerName: slime.name };
      if (GEAR[recipe.output]) {
        await items.addGear(db, slime.id, { ...product, durability: equipment.fullDurability(recipe.output, quality) });
        await worldFeed.onCrafted(db, slime, recipe.output); // первое в мире изделие — в летопись
      }
      else await items.addToInventory(db, slime.id, { ...product, quantity: recipe.quantity || 1 });
      const after = await applySkill(db, slime, recipe.skill, true, now);
      await players.updateSlimeNeeds(db, slime.id, {
        fatigue: needs.fatigueAfter(slime.fatigue, 'work', act.minutes * worldSim.effectsAt(now).fatigueMultiplier)
      });
      await events.addJournalEntry(db, {
        houseId: owner.house_id, slimeId: slime.id, type: 'craft.done', params: { recipe: act.recipe, quality, rarity }
      });
      await finish(db, slime);
      // Готовка — «приготовил», остальное ремесло — «смастерил». Хватает материалов на ещё
      // одну порцию — кнопка повтора (пожелание игрока; станок и знание проверит startCraft).
      const cookingDone = recipe.skill === 'cooking';
      const canRepeat = !crafting.missingInputs(act.recipe, await items.spendable(db, slime.id)).length;
      await notify(db, slime, cookingDone ? 'craft.done' : 'craft.made', {}, {
        keys: { item: `item.${recipe.output}`, quality: `quality.${quality}` },
        ...(canRepeat ? { buttons: [{ key: cookingDone ? 'craft.btn_again_cook' : 'craft.btn_again_make', data: `a:c:${act.recipe}` }] } : {})
      });
      await afterSkillNotes(db, slime, recipe.skill, after, {});
      return 'done';
    }

    if (act.type === 'build') {
      const b = await land.getBuilding(db, act.buildingId, { forUpdate: true });
      const skillRow = await items.getSkill(db, slime.id, 'construction');
      let pct = null;
      let complete = false;
      if (b && b.status === 'site') {
        const step = buildingSim.buildStep(b.kind, b.used, await land.siteStock(db, b.id), skillRow.practice);
        await land.takeSiteStock(db, b.id, step.take);
        await land.setUsed(db, b.id, step.used);
        pct = Math.floor(buildingSim.progress(b.kind, step.used) * 100);
        complete = step.complete;
        if (complete) await landService.completeBuilding(db, { ...b, used: step.used }, now);
        // Чужая стройка — хозяину «тебе помогли» (GDD §3.9.2, не чаще раза в N ч).
        await require('./buildHelpService').notifyHelp(db, b, slime, 'step', { pct, now });
        await require('./buildHelpService').practiceHelp(db, b, slime, now); // «Поручения» за помощь (GDD §5.2)
      }
      const after = await applySkill(db, slime, 'construction', pct !== null, now);
      await players.updateSlimeNeeds(db, slime.id, {
        fatigue: needs.fatigueAfter(slime.fatigue, 'work', act.minutes * worldSim.effectsAt(now).fatigueMultiplier)
      });
      await events.addJournalEntry(db, {
        houseId: owner.house_id, slimeId: slime.id, type: complete ? 'build.complete' : 'build.step', params: { kind: act.kind, pct }
      });
      await finish(db, slime);
      if (pct !== null && !complete) {
        await notify(db, slime, 'build.progress', { pct }, {
          keys: { kind: `building.${act.kind}` },
          // Своя шутка у каждого здания — те же, что в сводке (journal.build_step_<здание>).
          joke: { key: `journal.build_step_${digestSim.buildJokeKind(act.kind)}`, fallback: 'journal.build_step', i: Math.floor(Math.random() * 1e6) },
          // Чужая стройка — «ещё» без повторного вопроса «точно помочь?» (уже согласился).
          buttons: [{ key: 'build.btn_again', data: `${b && Number(b.house_id) !== Number(slime.house_id) ? 'l:bf' : 'l:b'}:${act.buildingId}` }]
        });
      }
      await afterSkillNotes(db, slime, 'construction', after, {});
      return 'done';
    }

    if (act.type === 'farm') {
      const b = await land.getBuilding(db, act.buildingId, { forUpdate: true });
      let yard = b && husbandrySim.yardDef(b.kind) ? husbandrySim.yardOf(b, now) : null;
      const skillKey = b && husbandrySim.animalOf(b) ? 'husbandry' : 'farming';
      const spent = grainCount(act.grain);
      let got = {};
      // Пока трудился, двор мог измениться (работник собрал, посев погиб) — тогда зерно возвращается.
      const ok = Boolean(yard) && !husbandrySim.refusal(b, yard, act.op, now);
      if (ok) {
        if (act.op === 'sow') yard = { ...yard, crop: husbandrySim.sow(now) };
        else if (act.op === 'water') yard = { ...yard, crop: husbandrySim.water(yard.crop, now) };
        else if (act.op === 'feed') yard = { ...yard, trough: Math.min(husbandrySim.troughMax(husbandrySim.animalOf(b)), yard.trough + spent) };
        else {
          const skill = await items.getSkill(db, slime.id, skillKey);
          ({ yard, got } = await gatherYard(b, yard, act.op, { put: putToBag(db, slime, rng), random: () => rng.next(), practice: skill.practice }));
        }
        await husbandry.save(db, b.id, yard);
      } else for (const [g, x] of Object.entries(act.grain || {})) await items.giveBack(db, slime.id, g, x.parts, x.n);
      const after = await applySkill(db, slime, skillKey, ok, now);
      await players.updateSlimeNeeds(db, slime.id, {
        fatigue: needs.fatigueAfter(slime.fatigue, 'work', act.minutes * worldSim.effectsAt(now).fatigueMultiplier)
      });
      const [item, quantity] = Object.entries(got)[0] || [FIELD.crop, 0];
      if (ok) await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'farm.done', params: { op: act.op, kind: act.kind || 'farm', item, quantity, got } });
      await finish(db, slime);
      await notify(db, slime, ok ? `farm.done_${act.op}` : 'farm.failed', { n: spent }, {
        keys: { op: `farm.op_${act.op}`, kind: `building.${act.kind || 'farm'}` },
        lists: { list: Object.entries(got).map(([typeKey, n]) => ({ typeKey, quantity: n })) }
      });
      await afterSkillNotes(db, slime, skillKey, after, {});
      return 'done';
    }

    if (act.type === 'shift') return shiftRound(db, slime, act);

    if (act.type === 'city') {
      const { skill } = SETTLEMENT.roles[act.role];
      const row = await items.getSkill(db, slime.id, skill);
      const res = await settlementService.work(db, act.hallId, act.role, row.practice);
      const after = await applySkill(db, slime, skill, Boolean(res), now);
      await players.updateSlimeNeeds(db, slime.id, {
        fatigue: needs.fatigueAfter(slime.fatigue, 'work', act.minutes * worldSim.effectsAt(now).fatigueMultiplier)
      });
      await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'settlement.work', params: { role: act.role, cut: res?.cut || 0 } });
      await finish(db, slime);
      await notify(db, slime, res ? `settlement.done_${act.role}` : 'settlement.work_lost', { cut: res?.cut || 0, value: res?.value ?? 0 }, {
        buttons: [{ key: 'settlement.btn_again', data: `st:w:${act.hallId}:${act.role}` }]
      });
      await afterSkillNotes(db, slime, skill, after, {});
      return 'done';
    }

    if (act.type === 'research') {
      const lib = await land.getBuilding(db, act.libraryId);
      const skill = await items.getSkill(db, slime.id, 'scholarship');
      // Библиотека в поселении — +L очков (слой 9d).
      const L = lib ? await settlementService.sizeOf(db, lib.territory_id) : 0;
      const points = SCIENCE.research.base + Math.floor(skill.practice * SCIENCE.research.perPractice) + SETTLEMENT.bonus.research * L;
      let res = null;
      if (lib && lib.status === 'active' && lib.state?.target === act.target) {
        res = await knowledgeService.addPoints(db, lib.house_id, act.target, points, now);
      }
      const after = await applySkill(db, slime, 'scholarship', Boolean(res), now);
      await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'science.research', params: { knowledge: act.target, points: res ? points : 0 } });
      await finish(db, slime);
      const key = !res ? 'science.research_lost' : res.opened ? 'science.opened' : 'science.research_done';
      await notify(db, slime, key, { points, have: res?.points ?? 0, need: res?.need ?? 0 }, {
        keys: { knowledge: `science.k_${act.target}` }, buttons: [{ key: 'science.btn_again', data: `lib:r:${act.libraryId}` }]
      });
      await afterSkillNotes(db, slime, 'scholarship', after, {});
      return 'done';
    }

    if (act.type === 'road') {
      const res = await roadService.complete(db, slime, act);
      if (!res.ok) await giveBackCost(db, slime, act);
      const skill = ROADS.skill[act.op];
      const after = await applySkill(db, slime, skill, res.ok, now);
      await players.updateSlimeNeeds(db, slime.id, {
        fatigue: needs.fatigueAfter(slime.fatigue, 'work', act.minutes * worldSim.effectsAt(now).fatigueMultiplier)
      });
      if (res.ok) {
        await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: `road.${act.op}`, params: { q: slime.q, r: slime.r, dir: act.dir } });
        if (act.op === 'break') await roadAlarm(db, slime, act.dir, 'road.broken_by');
      }
      await finish(db, slime);
      await notify(db, slime, res.ok ? `road.done_${act.op}` : 'road.failed', {}, {
        keys: { dir: `dir.${act.dir}`, ...(res.ok ? {} : { reason: `activity.error_${res.reason}` }) }, buttons: [{ key: 'road.btn_open', data: 'rd:o' }]
      });
      await afterSkillNotes(db, slime, skill, after, {});
      return 'done';
    }

    if (act.type === 'siege') {
      const war = await warService.getWar(db, act.warId, { forUpdate: true });
      const skill = await items.getSkill(db, slime.id, 'siege');
      const manor = war ? await warService.targetManor(db, war) : null; // хозяин — до удара: усадьба может пасть
      const hit = war ? await warService.siegeHit(db, war, skill.practice, now) : null;
      const after = await applySkill(db, slime, 'siege', Boolean(hit?.damage), now);
      await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'war.siege', params: { war: act.warId, damage: hit?.damage || 0 } });
      if (war && hit) await worldFeed.onSiege(db, war, slime); // первый удар осады — в летопись
      // Хозяину усадьбы — итог удара (падение усадьбы — сообщением о конце войны).
      if (manor && hit && !hit.captured) {
        await realmService.notifyHouse(db, manor.house_id, hit.blocked ? 'war.siege_blocked_defender' : 'war.siege_hit_defender', {
          name: escapeHtml(slimeLabel(slime)), damage: hit.damage, left: hit.left, ...coords.params(manor)
        });
      }
      await finish(db, slime);
      const key = !hit ? 'war.siege_over' : hit.blocked ? 'war.siege_blocked' : hit.captured ? 'war.siege_captured' : 'war.siege_hit';
      await notify(db, slime, key, { damage: hit?.damage || 0, left: hit?.left ?? 0 }, {
        buttons: [{ key: 'war.btn_siege', data: 'wr:s' }], ...(hit?.captured ? { localized: { territory: hit.territory } } : {})
      });
      await afterSkillNotes(db, slime, 'siege', after, {});
      return 'done';
    }

    if (act.type === 'banditry') {
      const b = await land.getBuilding(db, act.buildingId, { forUpdate: true });
      const container = b && banditryContainer(b);
      const taken = [];
      // Начатый до запрета разбой в стартовой зоне ничего не уносит (GDD §15.4).
      const safe = b && (await world.getCellInfo(db, b.q, b.r))?.is_starter_zone;
      const yardKind = Boolean(b && husbandrySim.yardDef(b.kind)) && container === 'storage';
      if (container && !safe && b.q === slime.q && b.r === slime.r && !husbandry.robbedRecently(b, now)) {
        const share = yardKind ? HUSBANDRY.robShare : BANDITRY.share;
        const { rows } = await db.query('SELECT * FROM items WHERE container_type = $1 AND container_id = $2 ORDER BY id FOR UPDATE', [container, b.id]);
        const inv = await items.listInventory(db, slime.id);
        const limits = await items.inventoryLimits(db, slime.id);
        for (const row of rows) {
          if (treasury.isCoin(row.type_key)) continue; // монеты, сданные на стройку, не уносят: монета — не вещь (GDD §4.4.1)
          let q = Math.ceil(Number(row.quantity) * share);
          while (q > 0 && gathering.inventoryFits(inv, row.type_key, q, limits)) q -= 1;
          if (q <= 0) continue;
          const movedId = await trades.moveItem(db, row, q, 'transit', b.id);
          const moved = (await db.query('SELECT * FROM items WHERE id = $1', [movedId])).rows[0];
          await trades.deliver(db, { ...moved, quantity: Number(moved.quantity) }, { slimeId: slime.id, houseId: slime.house_id });
          inv.push({ type_key: row.type_key, quantity: q });
          taken.push({ item: row.type_key, quantity: q });
          // Со стройки — уменьшить и вклад (иначе отмена стройки вернула бы украденное).
          if (container === 'site') {
            await db.query(
              `UPDATE site_contributions SET quantity = GREATEST(0, quantity - $3)
                WHERE building_id = $1 AND type_key = $2 AND slime_id = (
                  SELECT slime_id FROM site_contributions WHERE building_id = $1 AND type_key = $2 ORDER BY quantity DESC LIMIT 1)`,
              [b.id, row.type_key, q]
            );
          }
        }
        // Двор фермерской (GDD §6.3.2): доля спелого урожая или готовой продукции и одна голова, кроме последней пары.
        let yard = yardKind ? husbandrySim.yardOf(b, now) : null;
        if (yard) {
          const animal = husbandrySim.animalOf(b);
          const loot = { put: putToBag(db, slime, rng), random: () => rng.next() };
          const add = (got) => { for (const [item, quantity] of Object.entries(got)) { const x = taken.find((y) => y.item === item); if (x) x.quantity += quantity; else taken.push({ item, quantity }); } };
          if (!animal || ANIMALS[animal].goods) {
            const r = await gatherYard(b, yard, animal ? 'collect' : 'harvest', { ...loot, share });
            yard = r.yard;
            add(r.got);
          }
          if (animal && !husbandrySim.refusal(b, yard, 'slaughter', now)) {
            const r = await gatherYard(b, yard, 'slaughter', loot);
            yard = r.yard;
            add(r.got);
          }
          await husbandry.save(db, b.id, yard);
        }
        if (yardKind) await db.query("UPDATE buildings SET state = COALESCE(state, '{}'::jsonb) || $2::jsonb WHERE id = $1", [b.id, JSON.stringify({ robbed_at: now.toISOString() })]);
      }
      const after = await applySkill(db, slime, 'ambush', taken.length > 0, now);
      // Что именно унесли — обеим сторонам (GDD §6.3.3).
      const loot = { list: stacks(taken) };
      await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'banditry.done', params: { kind: act.kind, taken } });
      if (b) {
        const { rows: [house] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [b.house_id]);
        await events.addJournalEntry(db, { houseId: b.house_id, type: 'banditry.suffered', params: { by: slime.name, kind: act.kind, taken } });
        await events.enqueueMessage(db, {
          chatId: house.user_id,
          payload: { key: taken.length ? 'banditry.robbed' : 'banditry.robbed_empty', params: { name: escapeHtml(slimeLabel(slime)) }, keys: { kind: `building.${act.kind}` }, lists: loot }
        });
      }
      await finish(db, slime);
      await notify(db, slime, taken.length ? 'banditry.done' : 'banditry.done_empty', {}, {
        keys: { kind: `building.${act.kind}` }, lists: loot
      });
      await afterSkillNotes(db, slime, 'ambush', after, {});
      return 'done';
    }

    if (act.type === 'book') {
      if (act.op === 'write') await bookService.addBook(db, slime.id, { skill: act.skill, milestone: act.milestone, author: slime.name, copyist: null });
      if (act.op === 'copy') await bookService.addBook(db, slime.id, { skill: act.skill, milestone: act.milestone, author: act.author, copyist: slime.name });
      if (act.op === 'read') await items.addTheory(db, slime.id, act.skill);
      const after = await applySkill(db, slime, 'scholarship', true, now);
      await players.updateSlimeNeeds(db, slime.id, {
        fatigue: needs.fatigueAfter(slime.fatigue, 'work', act.minutes * worldSim.effectsAt(now).fatigueMultiplier)
      });
      await events.addJournalEntry(db, {
        houseId: owner.house_id, slimeId: slime.id, type: `book.${act.op}`, params: { skill: act.skill, milestone: act.milestone }
      });
      await finish(db, slime);
      await notify(db, slime, `book.done_${act.op}`, { milestone: MILESTONES[act.milestone] }, {
        keys: { skill: `skill.${act.skill}` }
      });
      await afterSkillNotes(db, slime, 'scholarship', after, {});
      return 'done';
    }

    if (act.type === 'repair') {
      const { rows } = await db.query(
        "SELECT * FROM items WHERE id = $1 AND container_type = 'slime' AND container_id = $2 FOR UPDATE",
        [act.itemId, slime.id]
      );
      const plan = rows[0] && equipment.repairPlan(rows[0]);
      const skill = GEAR[act.typeKey].repair.skill;
      if (plan) {
        await db.query(
          `UPDATE items SET durability = $2, attrs = attrs || jsonb_build_object('max_durability', $3::numeric) WHERE id = $1`,
          [act.itemId, plan.newMax, plan.newBase]
        );
      }
      const after = await applySkill(db, slime, skill, true, now);
      await players.updateSlimeNeeds(db, slime.id, {
        fatigue: needs.fatigueAfter(slime.fatigue, 'work', act.minutes * worldSim.effectsAt(now).fatigueMultiplier)
      });
      await events.addJournalEntry(db, {
        houseId: owner.house_id, slimeId: slime.id, type: 'repair.done',
        params: { item: act.typeKey, material: act.material, cost: act.cost, max: plan?.newMax ?? null }
      });
      await finish(db, slime);
      await notify(db, slime, 'repair.done', { cost: act.cost, max: plan?.newMax ?? 0 }, {
        keys: { item: `item.${act.typeKey}`, material: `item.${act.material}` }
      });
      await afterSkillNotes(db, slime, skill, after, {});
      return 'done';
    }

    if (act.type === 'sleep') {
      const { hp, stamina } = vitalsAt(slime, now); // слайм ещё спит — восстановление удвоено
      // Отдых в убежище; в поселении — сильнее, при болезнях ≥ 50 — нет (слой 9d).
      let rested = {};
      if (act.shelter) {
        const at = act.guest ?? act.work ?? (await houseService.shelterOf(db, slime.id))?.building_id; // гость — не в своём (GDD §3.5.8)
        const b = at && await land.getBuilding(db, at);
        // Шалаш — отдых меньше (+10 %), дом и таверна — +20 %; в поселении — сильнее.
        // На рабочем месте — как в шалаше (GDD §3.14.8).
        const base = (act.work ? houseService.WORK_BED.restBonus : b && BUILDINGS[b.kind]?.shelter?.restBonus) ?? REST.bonus;
        const bonus = b ? await settlementService.restBonus(db, b, base) : REST.bonus;
        // Отдых — в реальных часах, как еда (без ускорения SIM_TIME_SCALE).
        if (bonus !== null) rested = { rested_until: new Date(now.getTime() + REST.hours * 60 * 60 * 1000), rest_bonus: bonus };
      }
      await players.updateSlimeNeeds(db, slime.id, { fatigue: 0, hp, hp_at: now, stamina, stamina_at: now, ...rested });
      await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'sleep.done', params: { shelter: Boolean(act.shelter), ...(act.work ? { work: true } : {}) } });
      await finish(db, slime);
      // Выспался — самоиграйка через 15 мин, а не через час (GDD §3.5.7); у «Стоять здесь» свой срок.
      if (!isAuto(slime) && !slime.hold) await players.shortenIdle(db, slime.id, AUTOPLAY.idleMinutes - AUTOPLAY.sleepIdleMinutes);
      await notify(db, slime, rested.rested_until ? 'sleep.done_rested' : (act.shelter ? 'sleep.done_sick' : 'sleep.done'), { hours: REST.hours, pct: Math.round((rested.rest_bonus || 0) * 100) },
        // Под открытым небом — те же шутки, что в сводке; при болезнях в поселении — без шутки (GDD §8.1.3).
        rested.rested_until || !act.shelter
          ? { joke: { key: rested.rested_until ? 'sleep.jokes_rested' : 'journal.sleep', i: Math.floor(Math.random() * 1e6) } } : {});
      return 'done';
    }

    await finish(db, slime);
    return 'cancelled';
  }

  async function finish(db, slime) {
    await players.updateSlimeState(db, slime.id, { q: slime.q, r: slime.r, activity: null, activityEventId: null });
    if (isAuto(slime)) await scheduleThink(db, slime.id, clock.now());
    else await bedService.noteWeary(db, slime.id, clock.now());
  }

  /** Дополнительные сообщения: освоение, упор в веху, полный инвентарь. */
  async function afterSkillNotes(db, slime, skill, after, { full }) {
    const keys = { skill: `skill.${skill}` };
    if (after.justMastered) {
      await worldFeed.onSkillMastered(db, slime, skill);
      await notify(db, slime, 'skill.mastered', {}, { keys });
      await tutorial.completeForSlime(db, slime.id, 'master'); // путь новичка (GDD §9.2)
    }
    if (full) await notify(db, slime, 'gather.inventory_full');
  }

  return { startGather, startCraft, startRepair, startBuild, startFarm, startWrite, startCopy, startRead, startBanditry, startSiege, startRoad, startResearch, startCityWork, startShift, interrupt, startSleep, eat, eatRaw, eatFromStorage, stop, handleActivityEvent, ACTIVITY_EVENT };
}

module.exports = { createActivityService, ActivityError, ACTIVITY_EVENT };
