'use strict';

// Самоиграйка (GDD §3.5.7): решение слайма по характеру — чистая функция, без БД.
// Первый характер — «Обжора»: забить все 3 слота сытости; сыт — раз в 30 мин бродит.

const needs = require('./needs');
const crafting = require('./crafting');
const { bestFood, workAction } = require('./behavior');
const { bedAction } = require('./bed');
const bellSim = require('./bell');
const { RECIPES } = require('../constants/recipes');
const { FOODS } = require('../constants/items');
const { FOOD } = require('../constants/needs');
const { AFK, BAD_FOOD } = require('../constants/afk');
const { AUTOPLAY, TEMPERAMENTS } = require('../constants/autoplay');

const MINUTE = 60 * 1000;

/** Рецепты еды — готовка (кулинария); сахар — ресурс, не еда (GDD §3.13.4). */
const COOKING = Object.freeze(Object.keys(RECIPES).filter((k) => RECIPES[k].skill === 'cooking' && FOODS[RECIPES[k].output] && !RECIPES[k].station));

/** Что «съестное» можно добыть: сама еда (ягоды) и всё, из чего готовят. */
const FOOD_SOURCES = Object.freeze(new Set([
  ...Object.keys(FOODS),
  ...COOKING.flatMap((k) => Object.keys(RECIPES[k].inputs))
]));

/**
 * Стоит ли добывать ингредиент: есть блюдо, где он нужен, его ещё не хватает, а остальное для
 * блюда уже в сумке или добывается здесь же (иначе копил бы травы для смеси без ягод).
 */
function usefulIngredient(res, w) {
  return COOKING.some((k) => {
    const inputs = RECIPES[k].inputs;
    if (!wanted(RECIPES[k].output, w)) return false;
    if (!inputs[res] || (w.counts[res] || 0) >= inputs[res]) return false;
    return Object.entries(inputs).every(([other, n]) => other === res || (w.counts[other] || 0) >= n || w.gatherHere.includes(other));
  });
}

/**
 * Нужна ли Обжоре эта еда: её нет в слотах сытости (одно блюдо дважды не едят, §3.5.2) и нет
 * в сумке — одна порция на блюдо, дальше ищет, чем забить другой слот.
 */
function wanted(food, w) {
  return !needs.eatRefusal(w.foodSlots, food, w.now) && !needs.poisonedBy(w.foodSlots, food, w.now) && !(w.counts[food] > 0);
}

/** Активен ли у слайма самостоятельный режим: АФК или самоиграйка. */
function isAuto(slime) {
  return Boolean(slime?.afk || slime?.autoplay_since);
}

/** Основа всех характеров — как в АФК: спать на усталости, отдыхать при малом здоровье. */
function basics(w, { allowJunk = false } = {}) {
  const bed = bedAction(w); // порог с учётом дороги домой и настройка «Где спать» (GDD §3.5.8)
  if (bed) return { action: bed };
  const food = bestFood(w.inventory, w.foodSlots, w.now, w.reactions, { allowJunk });
  const hungry = needs.activeSlots(w.foodSlots, w.now).length < FOOD.slots;
  if (w.hpPct < 30) {
    if (food && hungry) return { action: { type: 'eat', itemId: food.id } };
    return { action: { type: 'wait', minutes: AFK.restMinutes } };
  }
  return { food, hungry };
}

/** Делать нечего: раз в 30 мин — шаг в случайную сторону, иначе ждать (§3.5.7). */
function wanderOrWait(w) {
  const now = new Date(w.now);
  if (!w.nextWanderAt || now >= new Date(w.nextWanderAt)) {
    const to = w.steps.length ? w.steps[Math.floor(w.rng.next() * w.steps.length)] : null;
    const nextWanderAt = new Date(now.getTime() + AUTOPLAY.wanderMinutes * MINUTE);
    if (to) return { action: { type: 'move', to }, wander: true, nextWanderAt };
    return { action: { type: 'wait_until', at: nextWanderAt }, nextWanderAt };
  }
  return { action: { type: 'wait_until', at: new Date(w.nextWanderAt) } };
}

const step = (w) => (w.steps.length ? w.steps[Math.floor(w.rng.next() * w.steps.length)] : null);

/** «Обжора»: набить 3 слота сытости — есть, готовить, добывать съестное, искать; сыт — бродить. */
function decideGlutton(w) {
  const b = basics(w, { allowJunk: !bestFood(w.inventory, w.foodSlots, w.now, w.reactions) }); // хлам — если больше нечего
  if (b.action) return b;
  if (b.hungry) {
    if (b.food) return { action: { type: 'eat', itemId: b.food.id } };
    const recipe = COOKING.find((k) => wanted(RECIPES[k].output, w) && !crafting.missingInputs(k, w.counts).length);
    if (recipe) return { action: { type: 'craft', recipe } };
    const res = w.gatherHere.find((r) => FOODS[r] && !FOODS[r].junk && wanted(r, w)) || w.gatherHere.find((r) => usefulIngredient(r, w));
    if (res) return { action: { type: 'gather', resource: res } };
    const to = step(w);
    if (to) return { action: { type: 'move', to }, wander: true };
    return { action: { type: 'wait', minutes: AUTOPLAY.retryMinutes } };
  }
  return wanderOrWait(w);
}

/** Общее «поел, если есть пустой слот и еда» для остальных характеров. */
function eatIfHungry(b) {
  return b.hungry && b.food ? { action: { type: 'eat', itemId: b.food.id } } : null;
}

/** «Соня»: спит по часу где попало, между снами — шаг куда-нибудь. Храп — в сервисе. */
function decideSleepy(w) {
  const b = basics(w);
  if (b.action) return b;
  const meal = eatIfHungry(b);
  if (meal) return meal;
  if (w.lastNap) {
    const to = step(w);
    if (to) return { action: { type: 'move', to }, wander: true, lastNap: false };
  }
  return { action: { type: 'nap' }, lastNap: true };
}

/** «Хомяк»: добывает всё подряд, пока груз меньше ×2 грузоподъёмности; потом бродит. */
function decideHamster(w) {
  const b = basics(w);
  if (b.action) return b;
  const meal = eatIfHungry(b);
  if (meal) return meal;
  if (w.loadRatio < TEMPERAMENTS.hamster.maxLoad && w.gatherAll.length) {
    return { action: { type: 'gather', resource: w.gatherAll[Math.floor(w.rng.next() * w.gatherAll.length)], overfill: true } };
  }
  return wanderOrWait(w);
}

/** «Рыбак-неудачник»: к воде и рыбачить; хлам и падение в реку — в сервисе. */
function decideFisher(w) {
  const b = basics(w);
  if (b.action) return b;
  const meal = eatIfHungry(b);
  if (meal) return meal;
  if (w.gatherHere.includes('fish')) return { action: { type: 'gather', resource: 'fish' } };
  if (w.fishTarget) return { action: { type: 'move', to: w.fishTarget } };
  return wanderOrWait(w);
}

/** «Задира»: охотиться, если есть звери; нет — драться с пнём. Пень вместо зверя — в сервисе. */
function decideBrawler(w) {
  const b = basics(w);
  if (b.action) return b;
  const meal = eatIfHungry(b);
  if (meal) return meal;
  if (w.hpPct < 60) return wanderOrWait(w); // драться — со здоровьем получше
  return { action: { type: w.monstersHere ? 'hunt' : 'stump' } };
}

/** «Турист-философ»: бродит и рассуждает о тайнах Вселенной раз в 30 мин (радиус шире); заблудиться и сувенир — в сервисе. */
function decideTourist(w) {
  const b = basics(w);
  if (b.action) return b;
  const meal = eatIfHungry(b);
  if (meal) return meal;
  return wanderOrWait(w);
}

/** «Изобретатель»: готовит из того, что есть («бабах» — в сервисе), иначе добывает ингредиент. */
function decideInventor(w) {
  const b = basics(w);
  if (b.action) return b;
  const meal = eatIfHungry(b);
  if (meal) return meal;
  const recipe = COOKING.find((k) => !crafting.missingInputs(k, w.counts).length);
  if (recipe) return { action: { type: 'craft', recipe, tinker: true } };
  const res = w.gatherHere.find((r) => usefulIngredient(r, w)) || w.gatherHere.find((r) => FOODS[r] && !FOODS[r].junk);
  if (res) return { action: { type: 'gather', resource: res } };
  return wanderOrWait(w);
}

/** «Менестрель»: к ближайшему чужому слайму и спеть; никого — спеть пню (раз в несколько часов). */
function decideMinstrel(w) {
  const b = basics(w);
  if (b.action) return b;
  const meal = eatIfHungry(b);
  if (meal) return meal;
  if (w.canSing && w.audience?.here) return { action: { type: 'sing', slimeId: w.audience.slimeId } };
  if (w.canSing && w.audience) return { action: { type: 'move', to: w.audience } };
  if (w.canSing) return { action: { type: 'sing_stump' } };
  return wanderOrWait(w);
}

/**
 * «Трусливый охотник»: есть звери и набрался духу — нападает (плевок, затем бегство — в бою);
 * после — 60 мин собирается с духом (ест, бродит). Зверей нет — идёт искать.
 */
function decideCoward(w) {
  const b = basics(w);
  if (b.action) return b;
  const meal = eatIfHungry(b);
  if (meal) return meal;
  const now = new Date(w.now);
  const brave = !w.braveAt || now >= new Date(w.braveAt);
  if (!brave) return wanderOrWait(w);
  if (w.monstersHere) {
    return { action: { type: 'hunt', tactic: 'coward' }, braveAt: new Date(now.getTime() + TEMPERAMENTS.coward.courageMinutes * MINUTE) };
  }
  const to = step(w);
  if (to) return { action: { type: 'move', to }, wander: true };
  return wanderOrWait(w);
}

/**
 * Гриб, который Плутала съест сырым сейчас, или null: видений нет, слот еды свободен, прошло snackMinutes с
 * прошлого. Реакция «Несвежая еда» действует; первым — худший по качеству.
 */
function rawMushroom(w) {
  const { resource } = TEMPERAMENTS.rambler;
  if (w.nextSnackAt && new Date(w.now) < new Date(w.nextSnackAt)) return null;
  if (needs.activeSlots(w.foodSlots, w.now).length >= FOOD.slots || needs.poisonedBy(w.foodSlots, resource, w.now)) return null;
  const minQ = BAD_FOOD.minQuality[w.reactions?.badFood?.action] || 1;
  return w.inventory.filter((i) => i.type_key === resource && (i.quality ?? 3) >= minQ)
    .sort((a, b) => (a.quality ?? 3) - (b.quality ?? 3))[0] || null;
}

/**
 * «Грибной плутала»: ест грибы сырыми, собирает их и идёт туда, где они есть; от видений может уйти не туда
 * (w.strayTarget). Шансы видений и «заплутал», цели — в сервисе.
 */
function decideRambler(w) {
  const b = basics(w);
  if (b.action) return b;
  if (w.strayTarget) return { action: { type: 'move', to: w.strayTarget }, strayed: true };
  const raw = rawMushroom(w);
  if (raw) {
    const { snackMinutes } = TEMPERAMENTS.rambler;
    return { action: { type: 'eat_raw', itemId: raw.id }, nextSnackAt: new Date(new Date(w.now).getTime() + snackMinutes * MINUTE) };
  }
  const meal = eatIfHungry(b);
  if (meal) return meal;
  if (w.gatherHere.includes(TEMPERAMENTS.rambler.resource)) return { action: { type: 'gather', resource: TEMPERAMENTS.rambler.resource } };
  if (w.mushroomTarget) return { action: { type: 'move', to: w.mushroomTarget } };
  return wanderOrWait(w);
}

const DECIDERS = Object.freeze({
  glutton: decideGlutton, sleepy: decideSleepy, hamster: decideHamster, fisher: decideFisher,
  brawler: decideBrawler, tourist: decideTourist, inventor: decideInventor, minstrel: decideMinstrel, coward: decideCoward,
  rambler: decideRambler
});

/**
 * Решение самоиграйки по характеру слайма (неизвестный — как «Обжора»). Нанятый слайм с
 * невыполненной нормой после сна и еды идёт на смену — до характера (GDD §3.14.6); затем указ
 * правителя (GDD §3.15.2), если он есть, — тоже до характера.
 */
function decide(temperament, w) {
  // Колокол (GDD §3.5.11): после здоровья, сна и еды — выше работы, указа и характера.
  if (w.call) {
    const b = basics(w);
    if (b.action) return b;
    const meal = eatIfHungry(b);
    if (meal) return meal;
    const c = bellSim.callAction(w.call, w.here, w.now);
    return { action: c.action, bell: true, arrived: Boolean(c.arrived) };
  }
  if (w.work?.left > 0) {
    const b = basics(w);
    if (b.action) return b;
    const meal = eatIfHungry(b);
    if (meal) return meal;
    const work = workAction(w.work, w.here);
    if (work) return { action: work, work: true };
  }
  // Указ правителя (GDD §3.15.2): после сна, еды и работы — до характера. Что делать по указу,
  // решил движок АФК (w.decree.action) — самоиграйка лишь ставит его выше характера.
  if (w.decree?.action) {
    const b = basics(w);
    if (b.action) return b;
    const meal = eatIfHungry(b);
    if (meal) return meal;
    return { action: w.decree.action, decree: true };
  }
  return (DECIDERS[temperament] || decideGlutton)(w);
}

/**
 * «⚓ Стоять здесь» (GDD §3.5.9): заботится о себе на месте; нанятый уходит на смену и
 * возвращается. w.back — своё место, если слайм ушёл с него на смену.
 * @returns {{ action, back }} back — место, куда вернуться (null — стоит на нём)
 */
function decideHold(w) {
  const back = w.back && (w.back.q !== w.here.q || w.back.r !== w.here.r) ? { q: w.back.q, r: w.back.r } : null;
  const b = basics({ ...w, reactions: { ...w.reactions, sleepPlace: { action: 'here' } } });
  if (b.action) return { action: b.action, back };
  const meal = eatIfHungry(b);
  if (meal) return { action: meal.action, back };
  const work = workAction(w.work, w.here);
  if (work) return { action: work, back: back || (work.type === 'move' ? { q: w.here.q, r: w.here.r } : null) };
  if (back) return { action: { type: 'move', to: back }, back };
  return { action: { type: 'wait', minutes: AFK.idleRecheckMinutes }, back };
}

module.exports = { decide, decideHold, decideGlutton, isAuto, FOOD_SOURCES, COOKING, DECIDERS };
