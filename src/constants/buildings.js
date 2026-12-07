'use strict';

// Постройки (GDD §3.8.1, §3.9; техдизайн слоя 7, §4–§6). Стартовые значения баланса.
// cost — ресурсы стройки; builder — минимальная практика «Строительства»; upkeep — содержание
// в неделю (со склада рода, с 7b); durability — прочность готовой постройки.

const BUILDINGS = Object.freeze({
  manor: { cost: { wood: 60, stone: 60, clay: 30 }, builder: 0, upkeep: { wood: 10 }, durability: 500, claims: true }
  // 7b: house_home, storage, mint, tavern, smithy, tannery, weaving, farm; 7c: market
});

const LAND = Object.freeze({
  extraBuildings: 3,         // усадьба + 3 постройки на территорию
  unclaimAfterDays: 3,       // земля без вдохновения рода — ничья через 3 дня
  checkHours: 6,             // как часто worker проверяет землю
  accessModes: ['open', 'toll', 'closed'],
  tollCoins: ['coin_tin', 'coin_copper', 'coin_bronze'],
  tollAmounts: [1, 2, 5, 10]
});

// Стройка: одно действие строителя — 10 игровых минут, вкладывает 5 единиц + 1 за каждые
// 20 практики «Строительства».
const CONSTRUCTION = Object.freeze({ minutes: 10, baseUnits: 5, unitsPerPractice: 1 / 20 });

module.exports = { BUILDINGS, LAND, CONSTRUCTION };
