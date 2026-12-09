'use strict';

// Поселения (GDD §3.9.6; техдизайн слоя 9, §5). Стартовые значения баланса.

// Размеры (уровень ратуши) и титул страны, нужный для размера: kind титула и колонка единицы.
const SIZES = Object.freeze(['village', 'town', 'city', 'capital']);
const SIZE_TITLE = Object.freeze({ 2: 'county', 3: 'duchy', 4: 'kingdom' });

// Улучшение ратуши: вид стройки на её клетке по целевому уровню.
const UPGRADE_KIND = Object.freeze({ 2: 'town_hall_town', 3: 'town_hall_city', 4: 'town_hall_capital' });

const SETTLEMENT = Object.freeze({
  bonus: {
    rest: 0.05,          // +5 % × L к бонусу отдыха
    listingFee: 0.1,     // сбор рынка −10 % × L
    craftSpeed: 0.05,    // время ремесла в мастерской ×(1 − 0,05 × L)
    research: 1          // +L очков за исследование
  },
  problemMax: 100,
  problemThreshold: 50,
  tickHours: 24,
  filth: { perBuilding: 1, perResident: 2, divisor: 2, min: 1 },
  disease: { fromFilthDivisor: 10, decay: 5 },
  crime: { divisor: 3 },           // (постройки + жители)/3 − L
  theftShare: 0.1,                 // воры уносят 10 % стопки
  sickHours: 25,                   // болезнь жителя — до следующего тика
  sickRegen: 0.5,                  // здоровье восстанавливается вдвое медленнее
  work: { minutes: 60, base: 5, perPractice: 1 / 20 },
  roles: {
    sweeper: { metric: 'filth', skill: 'sweeping' },
    healer: { metric: 'disease', skill: 'healing' },
    guard: { metric: 'crime', skill: 'guarding' }
  }
});

// Кварталы (GDD §3.9.6): места под постройки внутри клетки ратуши — по действующему размеру
// (1 посёлок … 4 столица). Каждого вида — не больше одной; без усадьбы, ратуши, шалаша и фермы.
const QUARTERS = Object.freeze({ slots: { 1: 3, 2: 6, 3: 10, 4: 15 }, excluded: ['farm'] });

module.exports = { SIZES, SIZE_TITLE, UPGRADE_KIND, SETTLEMENT, QUARTERS };
