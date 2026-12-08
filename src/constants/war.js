'use strict';

// Отряды и война (GDD §3.8.5, §3.12.4–3.12.6; техдизайн слоя 9, §3). Стартовые значения.

const PARTY = Object.freeze({ maxSize: 5 });

const WAR = Object.freeze({
  holdDays: 3,                  // срок закрепления захваченной земли
  knockedOutHours: 24,          // нет слаймов нападающего на цели 24 ч — защитник победил
  callHours: 24,                // вассал должен вступить в войну за 24 ч
  cost: { coin: 'coin_copper', base: 10, growth: 1.5 },   // стоимость войны в день, +50 % в день
  tickMinutes: 60,              // проверка присутствия и оплаты — раз в час реального времени
  siege: { minutes: 30, base: 20, perPractice: 1 / 5 }    // урон осады по прочности постройки
});

module.exports = { PARTY, WAR };
