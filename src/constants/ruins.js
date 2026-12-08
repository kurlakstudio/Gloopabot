'use strict';

// Руины-данжи (GDD §3.9.5; техдизайн слоя 9, §5.5). Стартовые значения баланса.
const RUINS = Object.freeze({
  days: 7,                                   // заброшено 7 дней — данж
  resource: 'ruins',                         // метка стража в raid_bosses
  boss: 'ruin_guardian',
  hpPerBuilding: 150,
  heavy: { manor: 2, town_hall: 2 },         // усадьба и ратуша — ×2
  coinPerBuilding: { coin: 'coin_copper', amount: 5 }
});

module.exports = { RUINS };
