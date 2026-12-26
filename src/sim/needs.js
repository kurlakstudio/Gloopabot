'use strict';

// Еда, выносливость, усталость и сон (GDD §3.5.1–3.5.2; техдизайн слоя 2, §3).

const SICK_REGEN = require('../constants/settlement').SETTLEMENT.sickRegen;
const { FATIGUE, FOOD, BASE_STATS, STAMINA, FOOD_QUALITY, FOOD_POISON, POISON_BY_KEY } = require('../constants/needs');
const { FOODS } = require('../constants/items');
const { HEALTH } = require('../constants/monsters');
const { minutesBetween } = require('./time');

/** Сколько минут действует еда: обычная — час, из фермерских продуктов — своё (GDD §3.9.11). */
function foodMinutes(foodKey) {
  return FOODS[foodKey]?.minutes || FOOD.durationMinutes;
}

/** Сила еды в момент now: 1 → 0 (полная первую половину срока, затем линейно). 0 — истекла. */
function foodStrength(slot, now) {
  // Еда — в реальных минутах, без ускорения SIM_TIME_SCALE: на тесте с ускорением она иначе
  // кончалась за минуту (на проде ускорения нет — то же самое).
  const age = (new Date(now).getTime() - new Date(slot.eaten_at).getTime()) / 60000;
  const whole = foodMinutes(slot.food);
  if (age >= whole) return 0;
  const full = whole * FOOD.fullStrengthShare;
  if (age <= full) return 1;
  return 1 - (age - full) / (whole - full);
}

/** Слот отравления действует slotMinutes (GDD §3.5.2) — без угасания, весь срок. */
function poisonActive(slot, now) {
  return (new Date(now).getTime() - new Date(slot.eaten_at).getTime()) / 60000 < FOOD_POISON.slotMinutes;
}

/** Действующие слоты (истёкшие отбрасываются); отравления — тоже слоты. */
function activeSlots(slots, now) {
  return (slots || []).filter((s) => (s.poison ? poisonActive(s, now) : foodStrength(s, now) > 0));
}

/** Отравился ли этой едой (слот отравления ещё держится). Сам слайм (АФК, самоиграйка) её не ест. */
function poisonedBy(slots, foodKey, now) {
  return activeSlots(slots, now).some((s) => s.poison && s.food === foodKey);
}

/** Действующие отравления: [{ poison, food, eaten_at, …эффект из FOOD_POISON.kinds }]. */
function activePoisons(slots, now) {
  return activeSlots(slots, now).filter((s) => s.poison).map((s) => ({ ...POISON_BY_KEY[s.poison], ...s }));
}

/** Вид отравления едой foodKey: обычно «свой», с шансом otherChance — случайный другой. */
function rollPoisonKind(rng, foodKey) {
  const own = FOOD_POISON.kinds[foodKey];
  if (!own) return null;
  if (rng.next() < 1 - FOOD_POISON.otherChance) return own; // верхние 10 % броска — «чужое»
  const others = Object.values(FOOD_POISON.kinds).filter((k) => k.key !== own.key);
  return others[Math.min(others.length - 1, Math.floor(rng.next() * others.length))];
}

/** Во сколько раз навык «Здоровье» снижает шанс отравления (GDD §3.5.2). */
function healthFactor(practice = 0) {
  return Math.max(FOOD_POISON.minFactor, 1 - Number(practice) * FOOD_POISON.perPractice);
}

/** Шанс отравиться едой качества quality при практике «Здоровья» practice. */
function poisonChance(quality, practice = 0, foodKey = null) {
  if (FOOD_POISON.kinds[foodKey]?.always) return 1; // хлам «со вкусом еды» — отравление наверняка
  const base = FOOD_POISON.chance[quality ?? 3] || 0;
  return base * healthFactor(practice);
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
    if (s.poison) { stamina += POISON_BY_KEY[s.poison]?.maxStamina || 0; continue; } // отравление — без бонуса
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
  const poisoned = active.filter((s) => s.poison).length; // отравления держат слот весь срок
  const meals = active.filter((s) => !s.poison);
  const same = meals.find((s) => s.food === foodKey);
  if (same && foodStrength(same, now) >= FOOD.canEatBelowStrength) return 'same_food';
  const fresh = meals.filter((s) => s.food !== foodKey && foodStrength(s, now) >= FOOD.canEatBelowStrength);
  if (poisoned + fresh.length >= FOOD.slots) return 'slots_full';
  return null;
}

/**
 * Съесть: заменить ту же еду или самый слабый слот; слот помнит качество съеденного.
 * Предполагает eatRefusal === null.
 */
function eat(slots, foodKey, now, quality = 3, poison = null) {
  const active = activeSlots(slots, now);
  const poisons = active.filter((s) => s.poison);
  // Та же еда заменяется; отравление — нет (оно не «эта еда», а занятый слот).
  let meals = active.filter((s) => !s.poison && (poison || s.food !== foodKey));
  if (poisons.length + meals.length >= FOOD.slots) {
    meals = meals.sort((a, b) => foodStrength(b, now) - foodStrength(a, now)).slice(0, Math.max(0, FOOD.slots - 1 - poisons.length));
  }
  const slot = poison
    ? { food: foodKey, quality, poison, eaten_at: new Date(now).toISOString() }
    : { food: foodKey, quality, eaten_at: new Date(now).toISOString() };
  return [...poisons, ...meals, slot];
}

/** Множитель длительности занятий от сытости: каждый слот −5 %. */
function durationMultiplier(slots, now) {
  const active = activeSlots(slots, now);
  const fed = active.filter((s) => !s.poison).length; // отравление не ускоряет
  const slow = active.filter((s) => s.poison).reduce((x, s) => x + (POISON_BY_KEY[s.poison]?.slow || 0), 0);
  return (1 - FOOD.speedBonusPerSlot * fed) * (1 + slow);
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
/** cap — потолок: обычно 100, на смене — до переутомления (GDD §3.14.5). */
function fatigueAfter(fatigue, kind, minutes, cap = FATIGUE.max) {
  return Math.min(cap, Number(fatigue) + FATIGUE.perMinute[kind] * minutes);
}

/** Переутомление (GDD §3.14.5): усталость выше обычного предела. */
function isOverworked(fatigue) {
  return Number(fatigue) > FATIGUE.max;
}

function isExhausted(fatigue) {
  return Number(fatigue) >= FATIGUE.max;
}

/**
 * Сколько усталости в час снимает сон (GDD §3.5.1): shelter — описание убежища из BUILDINGS
 * (шалаш — своё число, остальные — общее), null — сон «где придётся».
 */
function sleepRate(shelter = null) {
  return shelter ? (shelter.sleepPerHour ?? FATIGUE.shelterRecoveryPerHour) : FATIGUE.sleepRecoveryPerHour;
}

/** Длительность сна в игровых минутах, чтобы снять всю усталость; shelter — как в sleepRate. */
function sleepMinutes(fatigue, shelter = null) {
  return (Number(fatigue) / sleepRate(shelter)) * 60;
}

module.exports = {
  poisonedBy,
  foodMinutes, foodStrength, activeSlots, foodBonuses, maxStats, eatRefusal, eat, durationMultiplier,
  currentStamina, currentHp, fatigueAfter, isOverworked, isExhausted, sleepRate, sleepMinutes, qualityMultiplier, foodBonus, activePoisons, healthFactor, poisonChance, rollPoisonKind
};
