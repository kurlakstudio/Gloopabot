'use strict';

// Страны и аукцион (GDD §3.8, §7.1.1; техдизайн слоя 9, §2–§2a). Стартовые значения.

const TAX = Object.freeze({ rates: [0, 5, 10, 15, 20, 25, 30] });   // налог с добычи вассала, %; выше 20 — со знанием «Налоговое право»

const ALLIANCE = Object.freeze({ endHours: 24 }); // расторгнутый союз действует ещё столько (GDD §3.8.5)

const AUCTION = Object.freeze({
  days: [1, 3, 7],               // срок торгов
  starts: [1, 7, 14, 30, 60, 90, 180],
  buyouts: [0, 2, 3, 5],         // выкуп: 0 — нет, иначе ×стартовая цена
  steps: [1, 7, 30],             // ставка: + столько дней к лучшей
  fee: 0.1,                      // сбор аукциона — сгорает
  denominations: { inspiration_30d: 30, inspiration_7d: 7, inspiration_1d: 1 }
});

module.exports = { TAX, ALLIANCE, AUCTION };
