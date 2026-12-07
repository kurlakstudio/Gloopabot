'use strict';

// Монстры подслоя 2b (техдизайн слоя 2, §8). habit — любимое боевое действие (повадка).
// where: ландшафты; outsideStarter — только вне стартовой зоны; region — только в этом регионе.

const MONSTERS = Object.freeze({
  slug_beetle: {
    hp: 20, damage: 3, armor: 0, habit: 'defense',
    where: { terrains: ['meadow', 'field'] },
    loot: [{ item: 'chitin', min: 1, max: 1 }]
  },
  biter_hare: {
    hp: 25, damage: 4, armor: 0, habit: 'melee',
    where: { terrains: ['meadow', 'field'] },
    loot: [{ item: 'meat', min: 1, max: 1 }, { item: 'hide', min: 1, max: 1 }]
  },
  marsh_toad: {
    hp: 35, damage: 5, armor: 1, habit: 'ranged',
    where: { terrains: ['marsh', 'floodplain'] },
    loot: [{ item: 'meat', min: 1, max: 1 }, { item: 'herbs', min: 1, max: 2 }]
  },
  stone_crab: {
    hp: 45, damage: 5, armor: 3, habit: 'defense',
    where: { terrains: ['hill', 'coast'] },
    loot: [{ item: 'meat', min: 1, max: 1 }, { item: 'stone', min: 1, max: 2 }]
  },
  steppe_wolf: {
    hp: 50, damage: 8, armor: 1, habit: 'melee',
    where: { terrains: ['meadow'], outsideStarter: true, region: 'east' },
    loot: [{ item: 'meat', min: 1, max: 2 }, { item: 'hide', min: 1, max: 2 }]
  }
});

const COMBAT = Object.freeze({
  actions: ['melee', 'ranged', 'defense'],
  // Треугольник: ключ сильнее значения (натиск > защита > плевок > натиск).
  beats: { melee: 'defense', defense: 'ranged', ranged: 'melee' },
  winMultiplier: 1.5,
  loseMultiplier: 0.5,
  baseDamage: 5,
  practicePerDamage: 20,   // урон + практика / 20
  staminaCost: { melee: 5, ranged: 5, defense: 2 },
  habitChance: 0.6,
  fleeChance: 0.5,
  manualTurnSeconds: 30,   // реальные секунды на выбор хода; не выбрал — защита
  maxRounds: 30,
  minutesPerRound: 0.5     // для усталости: бой утомляет как бой
});

const DEATH = Object.freeze({
  reviveMinutes: 30,          // игровые минуты (с ускорением времени для dev)
  lostResourcesShare: 0.2,    // теряется 20 % переносимых ресурсов
  gearWearShare: 0.1,         // снаряжение −10 % прочности
  reviveHpShare: 0.5          // воскресает с половиной здоровья
});

const HEALTH = Object.freeze({ regenPerMinute: 0.5, sleepRegenMultiplier: 2 });

module.exports = { MONSTERS, COMBAT, DEATH, HEALTH };
