'use strict';

// Указы правителя (GDD §3.15). Стартовые значения баланса.

const DECREES = Object.freeze({
  kinds: Object.freeze(['build', 'food', 'materials', 'boss', 'rally']),
  icons: Object.freeze({ build: '🏗', food: '🍖', materials: '🪵', boss: '🐉', rally: '📍' }),
  materials: Object.freeze(['wood', 'stone', 'clay']), // стройматериалы (§3.15.3)
  cost: Object.freeze({ coin: 'coin_copper', issue: 10, upkeep: 5, upkeepHours: 24 }), // из казны рода (GDD §3.15.1, §4.2)
  foodGoal: 100,          // «Еда»: на складах рода еды ≥ 100 — цель достигнута
  materialsGoal: 200,     // «Стройматериалы»: каждого ≥ 200 — цель достигнута
  maxCells: 15,           // клетка работы дальше 15 клеток от слайма — указ для него пропускается
  changeCooldownHours: 0, // издавать указ — не чаще раза в N ч (отменить — всегда); 0 — без перерыва (на время теста, 2026-12-18; было 1)
  rallyRecheckMinutes: 30, // на месте сбора — перепроверять указ раз в 30 мин
  skipMinutes: 30,        // указ не вышел (некуда дойти, нечего делать) — не пробовать его 30 мин
  // «🐉 Боссы» (§3.15.3, решение владельца 2026-12-21): в бой — только в рабочих оружии и доспехе;
  // нет — слайм делает простое сам (без освоения навыка, рецепт без знаний и станка) из того, что в
  // сумке или на складе страны.
  bossGear: Object.freeze({ weapon: 'club', armor: 'hide_armor' }),
  bossTactic: 'counter',  // бой по повадке босса
  candidateCells: 8       // сколько ближайших клеток проверять на запрет добычи (сезон, истощение)
});

module.exports = { DECREES };
