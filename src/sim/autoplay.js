'use strict';

// Самоиграйка (GDD §3.5.7): решение слайма по характеру — чистая функция, без БД.
// Первый характер — «Обжора»: забить все 3 слота сытости; сыт — раз в 30 мин бродит.

const needs = require('./needs');
const crafting = require('./crafting');
const { bestFood } = require('./behavior');
const { RECIPES } = require('../constants/recipes');
const { FOODS } = require('../constants/items');
const { FOOD } = require('../constants/needs');
const { AFK } = require('../constants/afk');
const { AUTOPLAY } = require('../constants/autoplay');

const MINUTE = 60 * 1000;

/** Рецепты еды — готовка (кулинария). */
const COOKING = Object.freeze(Object.keys(RECIPES).filter((k) => RECIPES[k].skill === 'cooking'));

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
    if (!inputs[res] || (w.counts[res] || 0) >= inputs[res]) return false;
    return Object.entries(inputs).every(([other, n]) => other === res || (w.counts[other] || 0) >= n || w.gatherHere.includes(other));
  });
}

/** Активен ли у слайма самостоятельный режим: АФК или самоиграйка. */
function isAuto(slime) {
  return Boolean(slime?.afk || slime?.autoplay_since);
}

/**
 * Решение «Обжоры».
 * @param {object} w — { fatigue, hpPct, foodSlots, inventory, counts, gatherHere: string[] (можно добыть
 *   здесь, не заблокировано, влезает), steps: {q,r}[] (куда можно шагнуть), shelter: {q,r}|null,
 *   here: {q,r}, reactions, now, nextWanderAt: Date|null, rng }
 * @returns {{ action: object, nextWanderAt?: Date, wander?: boolean }}
 *   action: sleep | move {to, toShelter?} | eat {itemId} | craft {recipe} | gather {resource}
 *   | wait {minutes} | wait_until {at}
 */
function decideGlutton(w) {
  const step = () => (w.steps.length ? w.steps[Math.floor(w.rng.next() * w.steps.length)] : null);

  // Основа — как в АФК: спать на усталости, отдыхать при малом здоровье.
  if (w.fatigue >= AFK.sleepAtFatigue) {
    const away = w.shelter && (w.shelter.q !== w.here.q || w.shelter.r !== w.here.r);
    if (away) return { action: { type: 'move', to: w.shelter, toShelter: true } };
    return { action: { type: 'sleep' } };
  }
  const food = bestFood(w.inventory, w.foodSlots, w.now, w.reactions);
  if (w.hpPct < 30) {
    if (food && needs.activeSlots(w.foodSlots, w.now).length < FOOD.slots) return { action: { type: 'eat', itemId: food.id } };
    return { action: { type: 'wait', minutes: AFK.restMinutes } };
  }

  // Голоден: есть → приготовить → добыть съестное → поискать рядом.
  if (needs.activeSlots(w.foodSlots, w.now).length < FOOD.slots) {
    if (food) return { action: { type: 'eat', itemId: food.id } };
    const recipe = COOKING.find((k) => !crafting.missingInputs(k, w.counts).length);
    if (recipe) return { action: { type: 'craft', recipe } };
    const res = w.gatherHere.find((r) => FOODS[r]) || w.gatherHere.find((r) => usefulIngredient(r, w));
    if (res) return { action: { type: 'gather', resource: res } };
    const to = step();
    if (to) return { action: { type: 'move', to }, wander: true };
    return { action: { type: 'wait', minutes: AUTOPLAY.retryMinutes } };
  }

  // Сыт: раз в 30 мин — шаг в случайную сторону, иначе ждать.
  const now = new Date(w.now);
  if (!w.nextWanderAt || now >= new Date(w.nextWanderAt)) {
    const to = step();
    const nextWanderAt = new Date(now.getTime() + AUTOPLAY.wanderMinutes * MINUTE);
    if (to) return { action: { type: 'move', to }, wander: true, nextWanderAt };
    return { action: { type: 'wait_until', at: nextWanderAt }, nextWanderAt };
  }
  return { action: { type: 'wait_until', at: new Date(w.nextWanderAt) } };
}

module.exports = { decideGlutton, isAuto, FOOD_SOURCES, COOKING };
