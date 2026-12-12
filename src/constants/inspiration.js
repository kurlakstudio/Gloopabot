'use strict';

// Вдохновение (GDD §7.1, §3.2; техдизайн слоя 5). Цены — стартовые, будут пересчитаны.
// Сроки вдохновения — реальное время: SIM_TIME_SCALE на них не действует (это подписка).

/** Виды предмета вдохновения: type_key → срок и цена в Telegram Stars. */
const INSPIRATION_ITEMS = Object.freeze({
  inspiration_1d: Object.freeze({ days: 1, price: 15 }),
  inspiration_7d: Object.freeze({ days: 7, price: 75 }),
  inspiration_30d: Object.freeze({ days: 30, price: 250 })
});

const INSPIRATION = Object.freeze({
  trialDays: 7,             // пробное — первому слайму, один раз на игрока
  warnHours: 24,            // напоминание до конца…
  shortWarnHours: 2,        // …у вдохновения короче shortUnderDays — раньше на 2 ч
  shortUnderDays: 2,
  stockContainer: 'house_stock'
});

/** Порог нового слайма (GDD §3.2): последний слайм рода освоил столько навыков. */
// maxSlimes — предел рода на тест (GDD §3.1, решение 2026-12-12): список слаймов и кнопки экранов рассчитаны на него.
const NEXT_SLIME = Object.freeze({ masteredSkills: 3, maxSlimes: 20 });

module.exports = { INSPIRATION_ITEMS, INSPIRATION, NEXT_SLIME };
