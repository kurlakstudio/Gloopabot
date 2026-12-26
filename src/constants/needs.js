'use strict';

// Потребности: усталость, сон, еда, выносливость (техдизайн слоя 2, §3).

const FATIGUE = Object.freeze({
  max: 100,
  perMinute: { work: 0.25, move: 0.15, fight: 1 },
  sleepRecoveryPerHour: 20,         // сон «где придётся»
  shelterRecoveryPerHour: 30        // сон в убежище (GDD §3.5.1); у шалаша своё — shelter.sleepPerHour
});

// Переутомление (GDD §3.14.5): на смене спать нельзя — усталость растёт выше 100, до max.
// Пока усталость > 100: дела смены медленнее (slowdown), провал круга (failChance), здоровье не
// восстанавливается. На max — слайм валится с ног: смена прервана, сон где стоит.
const OVERWORK = Object.freeze({ max: 150, slowdown: 0.25, failChance: 0.1 });

const FOOD = Object.freeze({
  slots: 3,
  durationMinutes: 60,              // GDD §3.5.2; реальные минуты — без ускорения SIM_TIME_SCALE
  fullStrengthShare: 0.5,           // первые 30 мин — полная сила, затем линейно к нулю
  canEatBelowStrength: 0.5,         // доесть можно, когда бонус < 50 %
  speedBonusPerSlot: 0.05           // каждый занятый слот −5 % длительности занятий
});

const BASE_STATS = Object.freeze({ hp: 50, stamina: 50 });

// Качество еды умножает её бонус к максимумам ❤️ и ⚡ (GDD §3.5.2, утверждено 2026-12-08).
// Длительность и ускорение занятий от качества не зависят. Слот без качества (съеден раньше) — 🔵.
const FOOD_QUALITY = Object.freeze({ 1: 0.6, 2: 0.8, 3: 1, 4: 1.25, 5: 1.5 });

const STAMINA = Object.freeze({
  regenPerMinute: 1,
  sleepRegenMultiplier: 2
});

// Отравление несвежей едой (GDD §3.5.2, утверждено 2026-12-09). Шанс по качеству; отравление
// занимает слот еды на slotMinutes реальных минут, бонуса нет. У каждой еды — своё отравление:
// fatigue — сразу +усталость; hp — сразу ±здоровье (не ниже 1); staminaZero — выносливость в 0;
// slow — пока слот занят, занятия дольше на долю; hpRegen — множитель восстановления здоровья;
// maxStamina — прибавка к максимуму ⚡ (отрицательная).
// Навык «Здоровье» растёт при каждом отравлении и снижает шанс: × max(minFactor, 1 − практика × perPractice).
const FOOD_POISON = Object.freeze({
  chance: { 1: 0.2, 2: 0.05 },
  slotMinutes: 60,
  skill: 'health',
  perPractice: 0.001,
  minFactor: 0.25,
  otherChance: 0.1,   // отравился — с этим шансом не «своим» видом, а случайным другим (для разнообразия)
  kinds: {
    berries: { key: 'diarrhea', icon: '🚽', fatigue: 20 },
    fried_fish: { key: 'vomit', icon: '🤮', hp: -15 },
    fried_meat: { key: 'indigestion', icon: '🪨', slow: 0.2 },
    baked_mushrooms: { key: 'visions', icon: '😵‍💫', staminaZero: true },
    berry_mix: { key: 'sour_belly', icon: '😖', hpRegen: 0.5 },
    flatbread: { key: 'mold_cough', icon: '🤧', maxStamina: -10 },
    bread: { key: 'mold_cough', icon: '🤧', maxStamina: -10 },
    fried_eggs: { key: 'vomit', icon: '🤮', hp: -15 },
    cheese: { key: 'sour_belly', icon: '😖', hpRegen: 0.5 },
    chicken_soup: { key: 'diarrhea', icon: '🚽', fatigue: 20 },
    stew: { key: 'visions', icon: '😵‍💫', staminaZero: true },
    meat_pie: { key: 'indigestion', icon: '🪨', slow: 0.2 },
    berry_pie: { key: 'diarrhea', icon: '🚽', fatigue: 20 },
    vital_juice: { key: 'diarrhea', icon: '🚽', fatigue: 20 },
    primitive_beer: { key: 'visions', icon: '😵‍💫', staminaZero: true },
    herbal_tea: { key: 'sour_belly', icon: '😖', hpRegen: 0.5 },
    seaweed: { key: 'vomit', icon: '🤮', hp: -15, always: true },      // хлам: отравление наверняка
    rusty_can: { key: 'indigestion', icon: '🪨', slow: 0.2, always: true }
  }
});

// Отравление по его виду (diarrhea, vomit…): эффект слота ищется по виду, а не по еде.
const POISON_BY_KEY = Object.freeze(Object.fromEntries(Object.values(FOOD_POISON.kinds).map((k) => [k.key, k])));

module.exports = { FATIGUE, OVERWORK, FOOD, BASE_STATS, STAMINA, FOOD_QUALITY, FOOD_POISON, POISON_BY_KEY };
