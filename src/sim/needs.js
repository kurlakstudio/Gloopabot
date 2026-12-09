'use strict';

// Еда, выносливость, усталость и сон (GDD §3.5.1–3.5.2; техдизайн слоя 2, §3).

const SICK_REGEN = require('../constants/settlement').SETTLEMENT.sickRegen;
const { FATIGUE, FOOD, BASE_STATS, STAMINA, FOOD_QUALITY } = require('../constants/needs');
const { FOODS } = require('../constants/items');
const { HEALTH } = require('../constants/monsters');
const { minutesBetween } = require('./time');

/** Сила еды в момент now: 1 → 0 (полная первые 30 мин, затем линейно). 0 — истекла. */
function foodStrength(slot, now) {
  // Еда — в реальных минутах, без ускорения SIM_TIME_SCALE: на тесте с ускорением она иначе
  // кончалась за минуту (на проде ускорения нет — то же самое).
  const age = (new Date(now).getTime() - new Date(slot.eaten_at).getTime()) / 60000;
  if (age >= FOOD.durationMinutes) return 0;
  const full = FOOD.durationMinutes * FOOD.fullStrengthShare;
  if (age <= full) return 1;
  return 1 - (age - full) / (FOOD.durationMinutes - full);
}

/** Действующие слоты (истёкшие отбрасываются). */
function activeSlots(slots, now) {
  return (slots || []).filter((s) => foodStrength(s, now) > 0);
}

/** Множитель бонуса еды от качества (GDD §3.5.2); без качества — 🔵 (×1). */
function qualityMultiplier(quality) {
  return FOOD_QUALITY[quality ?? 3] ?? 1;
}

/** Бонус одной еды качества quality при силе k: { hp, stamina }. */
function foodBonus(foodKey, quality, k = 1) {
  const m = qualityMultiplier(quality) * k;
  return { hp: FOODS[foodKey].hp * m, stamina: FOODS[foodKey].stamina * m };
}

/** Текущие бонусы еды к максимумам. */
function foodBonuses(slots, now) {
  let hp = 0;
  let stamina = 0;
  for (const s of activeSlots(slots, now)) {
    const b = foodBonus(s.food, s.quality, foodStrength(s, now));
    hp += b.hp;
    stamina += b.stamina;
  }
  return { hp, stamina };
}

function maxStats(slots, now) {
  const b = foodBonuses(slots, now);
  return { hp: BASE_STATS.hp + b.hp, stamina: BASE_STATS.stamina + b.stamina };
}

/**
 * Можно ли съесть еду foodKey.
 * @returns {string|null} причина отказа (not_food | same_food | slots_full) или null
 */
function eatRefusal(slots, foodKey, now) {
  if (!FOODS[foodKey]) return 'not_food';
  const active = activeSlots(slots, now);
  const same = active.find((s) => s.food === foodKey);
  if (same && foodStrength(same, now) >= FOOD.canEatBelowStrength) return 'same_food';
  const fresh = active.filter((s) => s.food !== foodKey && foodStrength(s, now) >= FOOD.canEatBelowStrength);
  if (fresh.length >= FOOD.slots) return 'slots_full';
  return null;
}

/**
 * Съесть: заменить ту же еду или самый слабый слот; слот помнит качество съеденного.
 * Предполагает eatRefusal === null.
 */
function eat(slots, foodKey, now, quality = 3) {
  let active = activeSlots(slots, now).filter((s) => s.food !== foodKey);
  if (active.length >= FOOD.slots) {
    active = active.sort((a, b) => foodStrength(b, now) - foodStrength(a, now)).slice(0, FOOD.slots - 1);
  }
  return [...active, { food: foodKey, quality, eaten_at: new Date(now).toISOString() }];
}

/** Множитель длительности занятий от сытости: каждый слот −5 %. */
function durationMultiplier(slots, now) {
  return 1 - FOOD.speedBonusPerSlot * activeSlots(slots, now).length;
}

/** Выносливость сейчас: сохранённое значение + восстановление с момента staminaAt. */
function currentStamina({ stamina, staminaAt, max, now, sleeping = false }) {
  const minutes = Math.max(0, minutesBetween(staminaAt, now));
  const rate = STAMINA.regenPerMinute * (sleeping ? STAMINA.sleepRegenMultiplier : 1);
  return Math.min(max, Number(stamina) + minutes * rate);
}

/**
 * Здоровье сейчас: сохранённое значение + восстановление с момента hpAt (вне боя).
 * sickUntil — болезнь жителя поселения (слой 9d): до этого момента восстановление вдвое медленнее.
 */
function currentHp({ hp, hpAt, max, now, sleeping = false, sickUntil = null }) {
  let minutes = Math.max(0, minutesBetween(hpAt, now));
  if (sickUntil && new Date(sickUntil) > new Date(hpAt)) {
    const sick = Math.max(0, Math.min(minutes, minutesBetween(hpAt, new Date(Math.min(new Date(sickUntil).getTime(), new Date(now).getTime())))));
    minutes -= sick * (1 - SICK_REGEN);
  }
  const rate = HEALTH.regenPerMinute * (sleeping ? HEALTH.sleepRegenMultiplier : 1);
  return Math.min(max, Number(hp) + minutes * rate);
}

/** Усталость после занятия вида kind длиной minutes. */
function fatigueAfter(fatigue, kind, minutes) {
  return Math.min(FATIGUE.max, Number(fatigue) + FATIGUE.perMinute[kind] * minutes);
}

function isExhausted(fatigue) {
  return Number(fatigue) >= FATIGUE.max;
}

/** Длительность сна «где придётся» в игровых минутах, чтобы снять всю усталость. */
function sleepMinutes(fatigue) {
  return (Number(fatigue) / FATIGUE.sleepRecoveryPerHour) * 60;
}

module.exports = {
  foodStrength, activeSlots, foodBonuses, maxStats, eatRefusal, eat, durationMultiplier,
  currentStamina, currentHp, fatigueAfter, isExhausted, sleepMinutes, qualityMultiplier, foodBonus
};
