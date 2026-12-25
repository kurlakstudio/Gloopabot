'use strict';

// Колокол рода (GDD §3.5.11). Стартовые значения баланса.
const BELL = Object.freeze({
  cooldownHours: 12, // звонить — не чаще раза в 12 ч; столько же живёт зов, если слайм не дошёл
  cost: Object.freeze({ coin: 'coin_copper', amount: 5 }), // за удар, из казны рода (GDD §4.2)
  waitMinutes: 60    // пришёл — ждёт на месте час
});

module.exports = { BELL };
