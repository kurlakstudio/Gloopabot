'use strict';

// Справочник (GDD §8.5): разделы по порядку и числа для их текстов — из констант, чтобы справочник
// не расходился с игрой. Общее для бота (src/handlers/guide-handlers.js) и сайта (GET /api/guide):
// бот рисует разделы кнопками, сайт — списком; текст у обоих — guide.text_<раздел> локали.

const { RENAME } = require('../constants/renames');
const { translate } = require('../locales');
const { FATIGUE, FOOD, BASE_STATS, FOOD_QUALITY, FOOD_POISON, OVERWORK, STAMINA } = require('../constants/needs');
const { REST, MARKET, LAND, BUILDINGS, POLLUTING_KINDS, CONSTRUCTION, DEMOLISH, UPKEEP } = require('../constants/buildings');
const { MONSTERS, COMBAT, DEATH, BOSS_ENCOUNTER, HUNT_SEARCH } = require('../constants/monsters');
const { SCARCITY, RAID, GAME, RESERVE_BOOST, SEASONS, MIGRATIONS, MIGRATING_MONSTERS, MONSTER_MIGRATIONS } = require('../constants/world');
const { FOODS, NATURAL_QUALITY, QUALITY_CAP, QUALITY_ICON } = require('../constants/items');
const { FIELD, ANIMALS, HERD, HUSBANDRY } = require('../constants/husbandry');
const { BELL } = require('../constants/bell');
const { AFK, BED, SHARED_SCENARIOS_MAX, SHARE_COST, LIMITS, DEFAULT_REACTIONS, SCENARIO_NAME_MAX } = require('../constants/afk');
const { MILESTONES, MASTERY_SUCCESSES } = require('../constants/skills');
const { INSPIRATION, NEXT_SLIME } = require('../constants/inspiration');
const { LOOT_SHARE, OUTLAW_DAYS, FLEE_PROTECTION_SECONDS } = require('../sim/pvp');
const { INTRUDERS } = require('../constants/intruders');
const { QUARTERS } = require('../constants/settlement');
const { SCIENCE } = require('../constants/science');
const { BUYOUT } = require('../constants/seats');
const { WAR } = require('../constants/war');
const { ROADS } = require('../constants/roads');
const { OVERLOAD, RECIPES } = require('../constants/recipes');
const { BOOKS } = require('../constants/books');
const { GEAR, GEAR_QUALITY, WEAR } = require('../constants/equipment');
const { AUTOPLAY, TEMPERAMENTS: TM } = require('../constants/autoplay');
const { SLIMES_PAGE, SLIME_EMOJI } = require('../constants/slimes');
const { JOB_POSTS, JOBS, EXTRACTION, STEWARD } = require('../constants/jobs');
const needs = require('../sim/needs');
const extractionSim = require('../sim/extraction');
const { DECREES } = require('../constants/decrees');
const { ALLIANCE } = require('../constants/realm');
const { gearBonus } = require('../handlers/item-view');

const pct = (x) => Math.round(x * 100);
const num = (x) => String(x).replace('.', ',');

/** Разделы по порядку и числа для их текстов. */
const SECTIONS = Object.freeze({
  start: () => ({
    trialDays: INSPIRATION.trialDays, nextSlime: NEXT_SLIME.masteredSkills, maxSlimes: NEXT_SLIME.maxSlimes,
    steps: require('../sim/tutorial').STEPS.length, page: SLIMES_PAGE, emoji: SLIME_EMOJI.length
  }),
  needs: () => ({
    fatigueMax: FATIGUE.max, afkSleep: AFK.sleepAtFatigue, sleepPerHour: FATIGUE.sleepRecoveryPerHour,
    bedCells: AFK.shelterMaxCells, bedLast: BED.lastStrengthCells,
    sleepHut: needs.sleepRate(BUILDINGS.hut.shelter), sleepShelter: FATIGUE.shelterRecoveryPerHour,
    slots: FOOD.slots, foodMin: FOOD.durationMinutes, farmFoodMin: FOODS.bread.minutes,
    eatBelow: pct(FOOD.canEatBelowStrength), speed: pct(FOOD.speedBonusPerSlot), base: BASE_STATS.hp,
    rest: pct(REST.bonus), restHours: REST.hours, hutRest: pct(BUILDINGS.hut.shelter.restBonus),
    poisonPoor: pct(FOOD_POISON.chance[1]), poisonBad: pct(FOOD_POISON.chance[2]), poisonMin: FOOD_POISON.slotMinutes, poisonOther: pct(FOOD_POISON.otherChance),
    foodQ: [1, 2, 3, 4, 5].map((q) => `${QUALITY_ICON[q]} ×${String(FOOD_QUALITY[q]).replace('.', ',')}`).join(' · ')
  }),
  work: () => ({
    midTime: SCARCITY.medium.time, midFail: pct(SCARCITY.medium.fail), lowTime: SCARCITY.low.time, lowFail: pct(SCARCITY.low.fail),
    q1: pct(NATURAL_QUALITY[0][1]), q2: pct(NATURAL_QUALITY[1][1]), q3: pct(NATURAL_QUALITY[2][1]),
    i1: QUALITY_ICON[1], i2: QUALITY_ICON[2], i3: QUALITY_ICON[3], cap: QUALITY_ICON[QUALITY_CAP],
    overload: OVERLOAD.stepMultiplier, shoes: pct(1 - GEAR.chitin_shoes.moveSpeed),
    gearQ: [1, 2, 3].map((q) => `${QUALITY_ICON[q]} ×${num(GEAR_QUALITY[q].power)} / ×${num(GEAR_QUALITY[q].durability)}`).join(' · '),
    helpHours: CONSTRUCTION.helpNotifyHours, wearMin: WEAR.gatherMinutes
  }),
  recipes: (t) => ({ list: recipeLines(t), wearMin: WEAR.gatherMinutes }),
  hunt: () => ({
    search: HUNT_SEARCH.minutes, midFail: pct(SCARCITY.medium.fail * 2), lowFail: pct(SCARCITY.low.fail * 2),
    turn: COMBAT.manualTurnSeconds, habit: pct(COMBAT.habitChance), win: COMBAT.winMultiplier, lose: COMBAT.loseMultiplier,
    flee: pct(COMBAT.fleeChance), fleeStep: COMBAT.fleePracticePerPoint, fleeMax: pct(COMBAT.fleeChanceMax), rounds: COMBAT.maxRounds,
    costAttack: COMBAT.staminaCost.melee, costBlock: COMBAT.staminaCost.block, tiredRestore: COMBAT.tiredBlockRestore, staminaRegen: STAMINA.regenPerMinute,
    revive: DEATH.reviveMinutes, lost: pct(DEATH.lostResourcesShare), wear: pct(DEATH.gearWearShare), reviveHp: pct(DEATH.reviveHpShare)
  }),
  // Звери и кочевья (GDD §3.11.3, §8.5): где кто водится и по каким сезонам — из MONSTERS и MIGRATIONS.
  beasts: (t) => ({ list: beastLines(t), pollution: pollutionLines(t) }),
  bosses: (t) => ({
    chance: pct(BOSS_ENCOUNTER.chance), minChance: pct(BOSS_ENCOUNTER.minChance), reward: pct(RAID.rewardShare),
    packHp: RAID.bossHp.pack_leader, starter: RAID.starterScale,
    trophy: pct(RAID.trophyChance), trophyStarter: pct(RAID.trophyChanceStarter),
    prey: Object.entries(GAME.bosses).map(([boss, b]) => `  ${t('guide.boss_prey_line', {
      boss: t(`monster.${boss}`), prey: b.prey.map((k) => t(`monster.${k}`).toLowerCase()).join(', '), reward: t(`item.${b.reward}`)
    })}`).join('\n'),
    trophies: Object.entries(RAID.trophies).map(([boss, item]) => `  ${t('guide.boss_trophy_line', {
      boss: t(`monster.${boss}`), item: t(`item.${item}`), bonus: gearBonus({ t }, item, RAID.trophyQuality)
    })}`).join('\n')
  }),
  afk: () => ({
    scBase: LIMITS.scenarios.base, scMax: LIMITS.scenarios.max, stBase: LIMITS.steps.base, stMax: LIMITS.steps.max,
    recheck: AFK.idleRecheckMinutes, note: AFK.noteRepeatHours, round: AFK.roundMinutes, hpLow: DEFAULT_REACTIONS.hpLow.threshold,
    sleep: AFK.sleepAtFatigue, idle: AUTOPLAY.idleMinutes, idleSleep: AUTOPLAY.sleepIdleMinutes, wander: AUTOPLAY.wanderMinutes, radius: AUTOPLAY.radius,
    shared: SHARED_SCENARIOS_MAX, shareCost: SHARE_COST.amount, bellCost: BELL.cost.amount, bellHours: BELL.cooldownHours, bellWait: BELL.waitMinutes,
    scName: SCENARIO_NAME_MAX, holdIdle: AUTOPLAY.holdIdleMinutes
  }),
  // Характеры самоиграйки (GDD §3.5.7): числа — из TEMPERAMENTS.
  temperaments: () => ({
    idle: AUTOPLAY.idleMinutes, idleSleep: AUTOPLAY.sleepIdleMinutes, nap: TM.sleepy.napMinutes, snore: pct(TM.sleepy.snoreChance),
    load: TM.hamster.maxLoad, drop: pct(TM.hamster.dropChance), junk: pct(TM.fisher.junkChance), river: pct(TM.fisher.riverChance),
    riverF: TM.fisher.riverFatigue, stump: pct(TM.brawler.stumpChance), tRadius: TM.tourist.radius, lost: pct(TM.tourist.lostChance),
    lostF: TM.tourist.lostFatigue, souvenir: pct(TM.tourist.souvenirChance), boom: pct(TM.inventor.boomChance), boomF: TM.inventor.boomFatigue,
    courage: TM.coward.courageMinutes, sing: TM.minstrel.singerHours, target: TM.minstrel.targetHours, seek: TM.minstrel.seekRadius,
    mRadius: TM.rambler.seekRadius, snack: TM.rambler.snackMinutes, visions: pct(TM.rambler.visionChance), stray: pct(TM.rambler.strayChance),
    strayMin: TM.rambler.strayMin, strayMax: TM.rambler.strayMax
  }),
  // Книги на папирусе (2026-12-13): цена письма и переписки, рецепт папируса — из констант.
  skills: (t) => ({
    mastery: MASTERY_SUCCESSES, milestones: MILESTONES.join(' · '),
    write: listOf(t, BOOKS.write.cost), copy: listOf(t, BOOKS.copy.cost),
    papyrusIn: listOf(t, RECIPES.papyrus.inputs), papyrusMin: RECIPES.papyrus.minutes
  }),
  world: () => ({}),
  house: () => ({
    renameSlime: RENAME.slime, renameHouse: RENAME.house, renameBuilding: RENAME.building,
    huts: LAND.hutsPerHouse, hutCost: BUILDINGS.hut.cost.herbs, unclaim: LAND.unclaimAfterDays,
    manorBeds: BUILDINGS.manor.shelter.capacity, manorSlots: BUILDINGS.manor.storage.slots,
    hutDays: LAND.hutDays, quarters: Object.values(QUARTERS.slots).join(' / '), refund: pct(DEMOLISH.refundShare),
    neglect: pct(UPKEEP.neglectLoss), repair: pct(UPKEEP.repairShare)
  }),
  // Постройки: список собирается из BUILDINGS — цена, строитель, содержание, ночлег, склад (GDD §3.9).
  buildings: (t) => ({ list: buildingLines(t), off: offLines(t), roadUpkeep: listOf(t, ROADS.upkeep) }),
  processing: (t) => ({ list: processingLines(t) }),
  // Добывающие постройки (GDD §3.9.4): цена, запас, качество — из BUILDINGS и EXTRACTION.
  extraction: (t) => {
    const def = Object.values(BUILDINGS).find((d) => d.extract);
    return {
      list: extractionLines(t), boost: RESERVE_BOOST, cost: listOf(t, def.cost), min: def.builder, upkeep: listOf(t, def.upkeep),
      mineCost: listOf(t, BUILDINGS.copper_mine.cost), mineUpkeep: listOf(t, BUILDINGS.copper_mine.upkeep),
      xq: EXTRACTION.quality.map(([q, p]) => `${pct(p)} % ${QUALITY_ICON[q]}`).join(' / ')
    };
  },
  // Фермерские постройки (GDD §3.9.11): числа поля, стада и разбоя — из constants/husbandry.js.
  farming: (t) => ({
    list: buildingLines(t, (def) => def.yard), seeds: FIELD.seeds, yield: FIELD.yield, grow: FIELD.growHours, water: FIELD.waterHours,
    storm: pct(FIELD.loss.storm), frost: pct(FIELD.loss.frost), ripe: FIELD.ripeHours, rot: pct(FIELD.rotPerDay),
    animals: Object.entries(ANIMALS).map(([key, a]) => t(a.goods ? 'guide.animal_line' : 'guide.animal_line_meat', {
      animal: t(`yard.animal_${key}`), max: a.max, start: a.start, breed: a.breedHours, feed: String(a.feed).replace('.', ','),
      goods: a.goods ? `${t(`item.${a.goods.item}`)} ×${a.goods.perDay}` : '', meat: listOf(t, a.slaughter)
    })).join('\n'),
    trough: HERD.troughDays, bonus: pct(HUSBANDRY.bonusMax), rob: pct(HUSBANDRY.robShare), robHours: HUSBANDRY.robCooldownHours, foodMin: FOODS.bread.minutes
  }),
  // Работа и наём (GDD §3.14): должности по постройкам — из JOB_POSTS.
  jobs: (t) => ({
    posts: jobLines(t),
    coin: pct(STEWARD.base), coinStep: String(STEWARD.perPractice * 100 * 100).replace('.', ','), coinMax: pct(STEWARD.max), apply: JOBS.applicationHours, quota: JOBS.quotaMinutes / 60, day: JOBS.dayHours,
    salaryMax: Math.max(...JOBS.salaryAmounts), shift: JOBS.shiftMinutes / 60, round: JOBS.roundMinutes,
    absences: JOBS.absenceLimit, overMax: OVERWORK.max, slow: pct(OVERWORK.slowdown), fail: pct(OVERWORK.failChance),
    sleepAt: AFK.sleepAtFatigue
  }),
  // Страна и титулы (GDD §3.8.3–3.8.5): числа — из констант налога, войны и науки.
  realm: (t) => ({
    renameBarony: RENAME.land.barony, renameCounty: RENAME.land.county, renameDuchy: RENAME.land.duchy, renameKingdom: RENAME.land.kingdom,
    taxBase: SCIENCE.effects.taxMax.base, taxMax: SCIENCE.effects.taxMax.tax_law, callHours: WAR.callHours,
    buyout: BUYOUT.price, buyoutDays: BUYOUT.holdDays, holdDays: WAR.holdDays, warBase: WAR.cost.base, warGrowth: pct(WAR.cost.growth - 1), knocked: WAR.knockedOutHours,
    decreeIssue: DECREES.cost.issue, decreeUpkeep: DECREES.cost.upkeep, allianceHours: ALLIANCE.endHours, decreeBorder: DECREES.borderCells, decreeChange: DECREES.changeCooldownHours > 0 ? t('decree.guide_change', { hours: DECREES.changeCooldownHours }) : '', decreeFood: DECREES.foodGoal, decreeMaterials: DECREES.materialsGoal
  }),
  economy: () => ({ lotDays: MARKET.lotDays, fee: pct(MARKET.listingFee), commission: MARKET.commissionDefault }),
  conflict: () => ({ loot: pct(LOOT_SHARE), outlaw: OUTLAW_DAYS, flee: FLEE_PROTECTION_SECONDS, intruder: INTRUDERS.alertCooldownMinutes, farmRob: pct(HUSBANDRY.robShare) })
});

const listOf = (t, obj) => Object.entries(obj).map(([k, n]) => `${t(`item.${k}`)} ×${n}`).join(', ');

/** Рецепты по навыкам (GDD §3.13.3): из чего, сколько минут, где и какое знание нужно — из RECIPES. */
function recipeLines(t) {
  const bySkill = {};
  for (const r of Object.values(RECIPES)) (bySkill[r.skill] ||= []).push(r);
  return Object.entries(bySkill).map(([skill, list]) => [`<b>${t(`skill.${skill}`)}</b>`, ...list.map((r) => t('guide.recipe_line', {
    item: t(`item.${r.output}`), inputs: listOf(t, r.inputs), minutes: r.minutes,
    extra: (r.station ? t('guide.recipe_station', { station: t(`building.${r.station}`) }) : '')
      + (r.knowledge ? t('guide.recipe_knowledge', { knowledge: t(`science.k_${r.knowledge}`) }) : '')
  }))].join('\n')).join('\n\n');
}

/** Все постройки, которые можно заложить, — что делают и чего стоят (числа — из BUILDINGS). */
function buildingLines(t, only = (def) => !def.yard && !def.process) { // фермерские и перерабатывающие — свои разделы
  const out = [];
  for (const [kind, def] of Object.entries(BUILDINGS)) {
    if (def.disabled || def.upgradeOf || def.extract || !only(def)) continue; // добывающие — свой раздел
    const facts = [t('guide.b_cost', { cost: listOf(t, def.cost), min: def.builder })];
    if (def.upkeep) facts.push(t('guide.b_upkeep', { list: listOf(t, def.upkeep) }));
    if (def.shelter) facts.push(t('guide.b_shelter', { n: def.shelter.capacity, rest: pct(def.shelter.restBonus ?? REST.bonus), sleep: needs.sleepRate(def.shelter) }));
    if (def.storage) facts.push(t('guide.b_storage', { n: def.storage.slots }));
    out.push(`• <b>${t(`building.${kind}`)}</b> — ${t(`building.desc_${kind}`)}\n   ${facts.join(' · ')}`);
  }
  // Улучшения усадьбы (GDD §3.9.3a) и ратуши — стройки на клетке самой постройки.
  for (const [base, key] of [['manor', 'guide.b_seats'], ['town_hall', 'guide.b_upgrades']]) {
    const ups = Object.entries(BUILDINGS).filter(([, d]) => d.upgradeOf === base && !d.disabled && only(d))
      .map(([kind, d]) => `${t(`building.${kind}`)}: ${listOf(t, d.cost)} (${t('guide.b_builder', { min: d.builder })})`);
    if (ups.length) out.push(t(key, { list: ups.join('; ') }));
  }
  return out.join('\n');
}

/** Должность каждой постройки: кто, что делает, порог навыка (числа — из JOB_POSTS). */
function jobLines(t, only = (kind, p) => !p.extract && !p.yard && !BUILDINGS[kind].process) {
  return Object.entries(JOB_POSTS).filter(([kind, p]) => only(kind, p)).map(([kind, p]) => { // добывающие, фермерские и перерабатывающие — в своих разделах
    const req = p.skill ? t('job.req_skill', { skill: t(`skill.${p.skill}`), min: p.minPractice }) : t('job.req_none');
    const perk = p.perk ? ` · ${t('job.req_perk', { perk: t(`job.perk_${p.perk}`) })}` : '';
    return `• <b>${t(`building.${kind}`)}</b> — ${t(`job.post_${p.post}`)} (${req}${perk}): ${t(`job.duty_${p.post}`)}`;
  }).join('\n');
}

/** Перерабатывающие постройки (GDD §3.9.9): работник и что он делает, цена и содержание. */
function processingLines(t) {
  return Object.entries(BUILDINGS).filter(([, d]) => d.process && !d.disabled).map(([kind, d]) => [
    jobLines(t, (k) => k === kind),
    `   ${t('guide.b_cost', { cost: listOf(t, d.cost), min: d.builder })} · ${t('guide.b_upkeep', { list: listOf(t, d.upkeep) })}`
  ].join('\n')).join('\n');
}

/** Добывающие постройки (GDD §3.9.4): ресурс, работник с навыком, где ставится — из BUILDINGS и JOB_POSTS. */
function extractionLines(t) {
  return Object.entries(BUILDINGS).filter(([, d]) => d.extract).map(([kind, d]) => t('guide.x_line', {
    kind: t(`building.${kind}`), item: t(`item.${d.extract.item}`), post: t(`job.post_${JOB_POSTS[kind].post}`),
    skill: t(`skill.${JOB_POSTS[kind].skill}`), terrains: extractionSim.terrainsFor(kind).map((x) => t(`terrain.${x}`)).join(', ')
  })).join('\n');
}

/**
 * Звери охоты (GDD §3.11.3): ландшафты, ограничения, добыча и где водятся по сезонам. Кочующие —
 * по MIGRATIONS (у зверя своего региона — только сезоны, когда регион в кочевье); остальные — круглый год.
 */
function beastLines(t) {
  const region = (key) => t(`guide.region_${key}`);
  return Object.entries(MONSTERS).filter(([, m]) => !m.raid && m.where.terrains.length).map(([key, m]) => {
    const w = m.where;
    let where = '';
    if (w.region) where += t('guide.beast_region', { region: region(w.region) });
    if (w.outsideStarter) where += t('guide.beast_outside');
    if (m.rarity != null) where += t('guide.beast_rare');
    let when = t('guide.beast_all_year');
    if (MIGRATING_MONSTERS.includes(key)) {
      const herds = MONSTER_MIGRATIONS[key] || MIGRATIONS;
      when = w.region
        ? t('guide.beast_only', { seasons: SEASONS.filter((s) => herds[s].includes(w.region)).map((s) => t(`season.${s}`)).join(', ') })
        : SEASONS.map((s) => t('guide.beast_season', { season: t(`season.${s}`), regions: herds[s].map(region).join(', ') })).join(' · ');
    }
    const loot = m.loot.map((l) => `${t(`item.${l.item}`)} ×${l.min === l.max ? l.min : `${l.min}–${l.max}`}`).join(', ');
    return t('guide.beast_line', { name: t(`monster.${key}`), terrains: w.terrains.map((x) => t(`terrain.${x}`)).join(', '), where, loot, when });
  }).join('\n');
}

/** Загрязнение (GDD §3.9.9): кто заменяет дичь у каждой перерабатывающей постройки. */
function pollutionLines(t) {
  return POLLUTING_KINDS.map((kind) => {
    const p = BUILDINGS[kind].pollution;
    return t('guide.pollution_line', { monster: Object.values(p.byAnimal || [p.monster]).map((m) => t(`monster.${m}`)).join(' / '), kind: t(`building.${kind}`), radius: p.radius, share: pct(p.share) });
  }).join('; ');
}

/** Постройки, которые пока не закладываются. */
function offLines(t) {
  return Object.entries(BUILDINGS).filter(([, d]) => d.disabled).map(([kind]) => t(`building.${kind}`)).join(', ');
}

/**
 * Справочник для сайта на языке lang: все разделы с готовым текстом (HTML Telegram: <b>, <i>).
 * Текст зависит только от языка и констант — клиент может кэшировать его надолго.
 * @returns {{ key: string, title: string, text: string }[]}
 */
function guideView(lang) {
  const t = (key, params) => translate(lang, key, params);
  return Object.keys(SECTIONS).map((key) => ({ key, title: t(`guide.title_${key}`), text: t(`guide.text_${key}`, SECTIONS[key](t)) }));
}

module.exports = { SECTIONS, guideView, recipeLines, buildingLines, processingLines, jobLines, extractionLines, offLines, beastLines };
