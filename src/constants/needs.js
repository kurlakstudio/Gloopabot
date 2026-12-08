'use strict';

// Потребности: усталость, сон, еда, выносливость (техдизайн слоя 2, §3).

const FATIGUE = Object.freeze({
  max: 100,
  perMinute: { work: 0.25, move: 0.15, fight: 1 },
  sleepRecoveryPerHour: 20          // сон «где придётся»; убежище — слой 7
});

const FOOD = Object.freeze({
  slots: 3,
  durationMinutes: 60,              // GDD §3.5.2; реальные минуты — без ускорения SIM_TIME_SCALE
  fullStrengthShare: 0.5,           // первые 30 мин — полная сила, затем линейно к нулю
  canEatBelowStrength: 0.5,         // доесть можно, когда бонус < 50 %
  speedBonusPerSlot: 0.05           // каждый занятый слот −5 % длительности занятий
});

const BASE_STATS = Object.freeze({ hp: 50, stamina: 50 });

const STAMINA = Object.freeze({
  regenPerMinute: 1,
  sleepRegenMultiplier: 2
});

module.exports = { FATIGUE, FOOD, BASE_STATS, STAMINA };
