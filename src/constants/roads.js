'use strict';

// Мощёные дороги (GDD §3.9.10). Числа — стартовые значения баланса.
// stepFactor — множитель времени шага по дороге; upkeep — содержание каждой дороги в неделю;
// repairShare — доля цены за починку; minutes — игровые минуты занятия.
const ROADS = Object.freeze({
  cost: Object.freeze({ stone: 6, wood: 4 }),
  upkeep: Object.freeze({ stone: 1, wood: 1 }),
  repairShare: 0.5,
  stepFactor: 0.5,
  minutes: Object.freeze({ build: 30, repair: 15, break: 20 }),
  skill: Object.freeze({ build: 'construction', repair: 'construction', break: 'siege' })
});

const ROAD_OPS = Object.freeze(['build', 'repair', 'break']);

module.exports = { ROADS, ROAD_OPS };
