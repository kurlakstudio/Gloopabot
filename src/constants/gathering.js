'use strict';

// Добыча (техдизайн слоя 2, §4). Длительность в минутах игрового времени.

const GATHERABLES = Object.freeze({
  berries:    { terrains: ['meadow'],                  skill: 'foraging',    minutes: 2,  heavy: false },
  herbs:      { terrains: ['meadow', 'floodplain'],    skill: 'foraging',    minutes: 3,  heavy: false },
  wild_grain: { terrains: ['field'],                   skill: 'foraging',    minutes: 3,  heavy: false },
  flax:       { terrains: ['field'],                   skill: 'foraging',    minutes: 4,  heavy: false },
  mushrooms:  { terrains: ['grove'],                   skill: 'foraging',    minutes: 4,  heavy: false },
  reed:       { terrains: ['floodplain', 'riverbank'], skill: 'foraging',    minutes: 5,  heavy: false },
  clay:       { terrains: ['floodplain', 'riverbank'], skill: 'foraging',    minutes: 6,  heavy: false },
  wood:       { terrains: ['grove'],                   skill: 'woodcutting', minutes: 8,  heavy: true },
  fish:       { terrains: ['riverbank', 'coast'],      skill: 'fishing',     minutes: 10, heavy: false },
  stone:      { terrains: ['hill', 'foothill'],        skill: 'mining',      minutes: 10, heavy: true },
  tin_ore:    { terrains: ['hill', 'foothill'],        skill: 'mining',      minutes: 15, heavy: true },
  copper_ore: { terrains: ['hill', 'foothill'],        skill: 'mining',      minutes: 15, heavy: true }
});

const GATHER_RULES = Object.freeze({
  baseSuccess: 0.70,
  successPerPractice: 1 / 2000,   // +5 % за 100 практики (практика / 20 в процентах)
  maxSuccess: 0.95,
  bonusYieldPerPractice: 1 / 200, // шанс +1 к добыче
  heavyStaminaCost: 5,
  noStaminaSlowdown: 2,           // не хватило выносливости — вдвое дольше
  noToolSlowdown: 2               // без инструмента (2b) — вдвое дольше для дерева и руды
});

module.exports = { GATHERABLES, GATHER_RULES };
