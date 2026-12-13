'use strict';

// Справочник (GDD §8.5): механики игры по разделам — по образцу библиотеки Farm-tg, без наград.
// Числа в текстах подставляются из констант, чтобы справочник не расходился с игрой.
// Callback-данные: g:o — список разделов; g:s:<key> — раздел. Команда /help.

const { InlineKeyboard } = require('grammy');
const { FATIGUE, FOOD, BASE_STATS, FOOD_QUALITY, FOOD_POISON, OVERWORK } = require('../constants/needs');
const { REST, MARKET, LAND, BUILDINGS, CONSTRUCTION } = require('../constants/buildings');
const { COMBAT, DEATH, BOSS_ENCOUNTER, HUNT_SEARCH } = require('../constants/monsters');
const { SCARCITY, RAID } = require('../constants/world');
const { NATURAL_QUALITY, QUALITY_CAP, QUALITY_ICON } = require('../constants/items');
const { AFK, LIMITS, DEFAULT_REACTIONS } = require('../constants/afk');
const { MILESTONES, MASTERY_SUCCESSES } = require('../constants/skills');
const { INSPIRATION, NEXT_SLIME } = require('../constants/inspiration');
const { LOOT_SHARE, OUTLAW_DAYS, FLEE_PROTECTION_SECONDS } = require('../sim/pvp');
const { QUARTERS } = require('../constants/settlement');
const { SCIENCE } = require('../constants/science');
const { WAR } = require('../constants/war');
const { OVERLOAD } = require('../constants/recipes');
const { GEAR } = require('../constants/equipment');
const { AUTOPLAY, TEMPERAMENTS: TM } = require('../constants/autoplay');
const { SLIMES_PAGE, SLIME_EMOJI } = require('../constants/slimes');
const { JOB_POSTS, JOBS } = require('../constants/jobs');

const pct = (x) => Math.round(x * 100);

/** Разделы по порядку и числа для их текстов. */
const SECTIONS = Object.freeze({
  start: () => ({
    trialDays: INSPIRATION.trialDays, nextSlime: NEXT_SLIME.masteredSkills, maxSlimes: NEXT_SLIME.maxSlimes,
    steps: require('../sim/tutorial').STEPS.length, page: SLIMES_PAGE, emoji: SLIME_EMOJI.length
  }),
  needs: () => ({
    fatigueMax: FATIGUE.max, afkSleep: AFK.sleepAtFatigue, sleepPerHour: FATIGUE.sleepRecoveryPerHour,
    slots: FOOD.slots, foodMin: FOOD.durationMinutes, fullMin: Math.round(FOOD.durationMinutes * FOOD.fullStrengthShare),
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
    helpHours: CONSTRUCTION.helpNotifyHours
  }),
  hunt: () => ({
    search: HUNT_SEARCH.minutes, midFail: pct(SCARCITY.medium.fail * 2), lowFail: pct(SCARCITY.low.fail * 2),
    turn: COMBAT.manualTurnSeconds, habit: pct(COMBAT.habitChance), win: COMBAT.winMultiplier, lose: COMBAT.loseMultiplier,
    flee: pct(COMBAT.fleeChance), rounds: COMBAT.maxRounds,
    revive: DEATH.reviveMinutes, lost: pct(DEATH.lostResourcesShare), wear: pct(DEATH.gearWearShare), reviveHp: pct(DEATH.reviveHpShare)
  }),
  bosses: () => ({
    chance: pct(BOSS_ENCOUNTER.chance), minChance: pct(BOSS_ENCOUNTER.minChance), reward: pct(RAID.rewardShare),
    packHp: RAID.bossHp.pack_leader, starter: RAID.starterScale
  }),
  afk: () => ({
    scBase: LIMITS.scenarios.base, scMax: LIMITS.scenarios.max, stBase: LIMITS.steps.base, stMax: LIMITS.steps.max,
    recheck: AFK.idleRecheckMinutes, note: AFK.noteRepeatHours, round: AFK.roundMinutes, hpLow: DEFAULT_REACTIONS.hpLow.threshold,
    sleep: AFK.sleepAtFatigue, idle: AUTOPLAY.idleMinutes, wander: AUTOPLAY.wanderMinutes, radius: AUTOPLAY.radius
  }),
  // Характеры самоиграйки (GDD §3.5.7): числа — из TEMPERAMENTS.
  temperaments: () => ({
    idle: AUTOPLAY.idleMinutes, nap: TM.sleepy.napMinutes, snore: pct(TM.sleepy.snoreChance),
    load: TM.hamster.maxLoad, drop: pct(TM.hamster.dropChance), junk: pct(TM.fisher.junkChance), river: pct(TM.fisher.riverChance),
    riverF: TM.fisher.riverFatigue, stump: pct(TM.brawler.stumpChance), tRadius: TM.tourist.radius, lost: pct(TM.tourist.lostChance),
    lostF: TM.tourist.lostFatigue, souvenir: pct(TM.tourist.souvenirChance), boom: pct(TM.inventor.boomChance), boomF: TM.inventor.boomFatigue,
    courage: TM.coward.courageMinutes, sing: TM.minstrel.singerHours, target: TM.minstrel.targetHours, seek: TM.minstrel.seekRadius
  }),
  skills: () => ({ mastery: MASTERY_SUCCESSES, milestones: MILESTONES.join(' · ') }),
  world: () => ({}),
  house: () => ({
    extra: LAND.extraBuildings, huts: LAND.hutsPerHouse, hutCost: BUILDINGS.hut.cost.herbs, unclaim: LAND.unclaimAfterDays,
    manorBeds: BUILDINGS.manor.shelter.capacity, manorSlots: BUILDINGS.manor.storage.slots,
    hutDays: LAND.hutDays, quarters: Object.values(QUARTERS.slots).join(' / ')
  }),
  // Постройки: список собирается из BUILDINGS — цена, строитель, содержание, ночлег, склад (GDD §3.9).
  buildings: (t) => ({ list: buildingLines(t), off: offLines(t) }),
  // Работа и наём (GDD §3.14): должности по постройкам — из JOB_POSTS.
  jobs: (t) => ({
    posts: jobLines(t), apply: JOBS.applicationHours, quota: JOBS.quotaMinutes / 60, day: JOBS.dayHours,
    salaryMax: Math.max(...JOBS.salaryAmounts), shift: JOBS.shiftMinutes / 60, round: JOBS.roundMinutes,
    absences: JOBS.absenceLimit, overMax: OVERWORK.max, slow: pct(OVERWORK.slowdown), fail: pct(OVERWORK.failChance),
    sleepAt: AFK.sleepAtFatigue
  }),
  // Страна и титулы (GDD §3.8.3–3.8.5): числа — из констант налога, войны и науки.
  realm: () => ({
    taxBase: SCIENCE.effects.taxMax.base, taxMax: SCIENCE.effects.taxMax.tax_law, callHours: WAR.callHours,
    holdDays: WAR.holdDays, warBase: WAR.cost.base, warGrowth: pct(WAR.cost.growth - 1), knocked: WAR.knockedOutHours
  }),
  economy: () => ({ lotDays: MARKET.lotDays, fee: pct(MARKET.listingFee), commission: MARKET.commissionDefault }),
  conflict: () => ({ loot: pct(LOOT_SHARE), outlaw: OUTLAW_DAYS, flee: FLEE_PROTECTION_SECONDS })
});

const listOf = (t, obj) => Object.entries(obj).map(([k, n]) => `${t(`item.${k}`)} ×${n}`).join(', ');

/** Все постройки, которые можно заложить, — что делают и чего стоят (числа — из BUILDINGS). */
function buildingLines(t) {
  const out = [];
  for (const [kind, def] of Object.entries(BUILDINGS)) {
    if (def.disabled || def.upgradeOf) continue;
    const facts = [t('guide.b_cost', { cost: listOf(t, def.cost), min: def.builder })];
    if (def.upkeep) facts.push(t('guide.b_upkeep', { list: listOf(t, def.upkeep) }));
    if (def.shelter) facts.push(t('guide.b_shelter', { n: def.shelter.capacity, rest: pct(def.shelter.restBonus ?? REST.bonus) }));
    if (def.storage) facts.push(t('guide.b_storage', { n: def.storage.slots }));
    out.push(`• <b>${t(`building.${kind}`)}</b> — ${t(`building.desc_${kind}`)}\n   ${facts.join(' · ')}`);
  }
  const ups = Object.entries(BUILDINGS).filter(([, d]) => d.upgradeOf)
    .map(([kind, d]) => `${t(`building.${kind}`)}: ${listOf(t, d.cost)} (${t('guide.b_builder', { min: d.builder })})`);
  out.push(t('guide.b_upgrades', { list: ups.join('; ') }));
  return out.join('\n');
}

/** Должность каждой постройки: кто, что делает, порог навыка (числа — из JOB_POSTS). */
function jobLines(t) {
  return Object.entries(JOB_POSTS).map(([kind, p]) => {
    const req = p.skill ? t('job.req_skill', { skill: t(`skill.${p.skill}`), min: p.minPractice }) : t('job.req_none');
    const perk = p.perk ? ` · ${t('job.req_perk', { perk: t(`job.perk_${p.perk}`) })}` : '';
    return `• <b>${t(`building.${kind}`)}</b> — ${t(`job.post_${p.post}`)} (${req}${perk}): ${t(`job.duty_${p.post}`)}`;
  }).join('\n');
}

/** Постройки, которые пока не закладываются. */
function offLines(t) {
  return Object.entries(BUILDINGS).filter(([, d]) => d.disabled).map(([kind]) => t(`building.${kind}`)).join(', ');
}

function listScreen(ctx) {
  const kb = new InlineKeyboard();
  const keys = Object.keys(SECTIONS);
  keys.forEach((key, i) => {
    kb.text(ctx.t(`guide.title_${key}`), `g:s:${key}`);
    if (i % 2 === 1) kb.row();
  });
  if (keys.length % 2) kb.row();
  kb.text(ctx.t('common.back'), 'm:slime');
  return { text: ctx.t('guide.intro'), keyboard: kb };
}

function sectionScreen(ctx, key) {
  const keys = Object.keys(SECTIONS);
  const i = keys.indexOf(key);
  const text = `<b>${ctx.t(`guide.title_${key}`)}</b>\n\n${ctx.t(`guide.text_${key}`, SECTIONS[key](ctx.t))}`;
  const kb = new InlineKeyboard();
  if (i > 0) kb.text(`◀️ ${ctx.t(`guide.title_${keys[i - 1]}`)}`, `g:s:${keys[i - 1]}`);
  if (i < keys.length - 1) kb.text(`${ctx.t(`guide.title_${keys[i + 1]}`)} ▶️`, `g:s:${keys[i + 1]}`);
  kb.row().text(ctx.t('guide.btn_list'), 'g:o');
  return { text, keyboard: kb };
}

function registerGuideHandlers(bot) {
  async function edit(ctx, { text, keyboard }) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  bot.command('help', (ctx) => {
    const s = listScreen(ctx);
    return ctx.reply(s.text, { parse_mode: 'HTML', reply_markup: s.keyboard });
  });

  bot.callbackQuery('g:o', async (ctx) => {
    await ctx.answerCallbackQuery();
    return edit(ctx, listScreen(ctx));
  });

  bot.callbackQuery(/^g:s:(\w+)$/, async (ctx) => {
    const key = ctx.match[1];
    if (!SECTIONS[key]) return ctx.answerCallbackQuery();
    await ctx.answerCallbackQuery();
    return edit(ctx, sectionScreen(ctx, key));
  });
}

module.exports = { registerGuideHandlers, SECTIONS, listScreen, sectionScreen };
