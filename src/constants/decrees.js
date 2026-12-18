'use strict';

// Указы правителя (GDD §3.15). Стартовые значения баланса.

const DECREES = Object.freeze({
  kinds: Object.freeze(['build', 'food', 'materials', 'rally']),
  icons: Object.freeze({ build: '🏗', food: '🍖', materials: '🪵', rally: '📍' }),
  materials: Object.freeze(['wood', 'stone', 'clay']), // стройматериалы (§3.15.3)
  foodGoal: 100,          // «Еда»: на складах рода еды ≥ 100 — цель достигнута
  materialsGoal: 200,     // «Стройматериалы»: каждого ≥ 200 — цель достигнута
  maxCells: 15,           // клетка работы дальше 15 клеток от слайма — указ для него пропускается
  changeCooldownHours: 1, // издавать указ — не чаще раза в 1 ч (отменить — всегда)
  rallyRecheckMinutes: 30, // на месте сбора — перепроверять указ раз в 30 мин
  skipMinutes: 30,        // указ не вышел (некуда дойти, нечего делать) — не пробовать его 30 мин
  candidateCells: 8       // сколько ближайших клеток проверять на запрет добычи (сезон, истощение)
});

module.exports = { DECREES };
