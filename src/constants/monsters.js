'use strict';

// Монстры подслоя 2b (техдизайн слоя 2, §8). habit — любимое боевое действие (повадка).
// where: ландшафты; outsideStarter — только вне стартовой зоны; region — только в этом регионе.

const MONSTERS = Object.freeze({
  slug_beetle: {
    hp: 20, damage: 3, armor: 0, habit: 'block',
    where: { terrains: ['meadow', 'field'] },
    loot: [{ item: 'chitin', min: 1, max: 1 }]
  },
  biter_hare: {
    hp: 25, damage: 4, armor: 0, habit: 'melee',
    where: { terrains: ['meadow', 'field'] },
    loot: [{ item: 'meat', min: 1, max: 1 }, { item: 'hide', min: 1, max: 1 }]
  },
  // Оса и мышь (GDD §3.11.3): круглый год, чтобы на лугу и поле были не одни жуки.
  meadow_wasp: {
    hp: 22, damage: 5, armor: 0, habit: 'ranged',
    where: { terrains: ['meadow'] },
    loot: [{ item: 'berries', min: 1, max: 2 }]
  },
  field_mouse: {
    hp: 30, damage: 4, armor: 0, habit: 'melee',
    where: { terrains: ['field'] },
    loot: [{ item: 'meat', min: 1, max: 1 }, { item: 'wild_grain', min: 1, max: 1 }]
  },
  marsh_toad: {
    hp: 35, damage: 5, armor: 1, habit: 'ranged',
    where: { terrains: ['marsh', 'floodplain'] },
    loot: [{ item: 'meat', min: 1, max: 1 }, { item: 'herbs', min: 1, max: 2 }]
  },
  stone_crab: {
    hp: 45, damage: 5, armor: 3, habit: 'block',
    where: { terrains: ['hill', 'coast'] },
    loot: [{ item: 'meat', min: 1, max: 1 }, { item: 'stone', min: 1, max: 2 }]
  },
  steppe_wolf: {
    hp: 50, damage: 8, armor: 1, habit: 'melee',
    where: { terrains: ['meadow'], outsideStarter: true, region: 'steppe_bank' },
    loot: [{ item: 'meat', min: 1, max: 2 }, { item: 'hide', min: 1, max: 2 }]
  },
  // Монетный голем (GDD §4.1; слой 6b): редкий, в холмах вне стартовой зоны — холодный старт монет.
  // rarity — вес при выборе монстра на охоте (у остальных 1).
  coin_golem: {
    hp: 60, damage: 7, armor: 4, habit: 'block', rarity: 0.15,
    where: { terrains: ['hill', 'foothill'], outsideStarter: true },
    loot: [{ item: 'coin_copper', min: 3, max: 8 }]
  },
  // Монстры загрязнения (GDD §3.9.9) — вместо дичи возле перерабатывающих построек: копотник — у плавильни
  // и кузницы, грязевик — у гончарной, ворона-воровка — у монетного двора, обезображенный льняник — у ткацкой, горький тростинщик — у сахароварни, прогорклый похлёбыш — у трактира. Без добычи; where пуст: это не дичь — запас и счёт побед не трогает.
  soot_imp: { hp: 30, damage: 5, armor: 1, habit: 'ranged', pollution: true, where: { terrains: [] }, loot: [] },
  mudling:  { hp: 40, damage: 4, armor: 2, habit: 'block', pollution: true, where: { terrains: [] }, loot: [] },
  disfigured_flaxling: { hp: 35, damage: 5, armor: 0, habit: 'melee', pollution: true, where: { terrains: [] }, loot: [] },
  bitter_reedling: { hp: 30, damage: 6, armor: 0, habit: 'ranged', pollution: true, where: { terrains: [] }, loot: [] },
  rancid_brothling: { hp: 40, damage: 5, armor: 0, habit: 'block', pollution: true, where: { terrains: [] }, loot: [] },
  // Одичавшие соседи фермерских построек (GDD §3.9.11): тот же механизм, что загрязнение; добычи нет.
  rogue_weed:    { hp: 35, damage: 5, armor: 1, habit: 'melee', pollution: true, where: { terrains: [] }, loot: [] },
  feral_sheep:   { hp: 35, damage: 5, armor: 2, habit: 'block', pollution: true, where: { terrains: [] }, loot: [] },
  feral_cow:     { hp: 55, damage: 7, armor: 1, habit: 'melee', pollution: true, where: { terrains: [] }, loot: [] },
  feral_pig:     { hp: 45, damage: 7, armor: 2, habit: 'melee', pollution: true, where: { terrains: [] }, loot: [] },
  feral_rooster: { hp: 25, damage: 6, armor: 0, habit: 'melee', pollution: true, where: { terrains: [] }, loot: [] },
  thief_crow: { hp: 25, damage: 6, armor: 0, habit: 'melee', pollution: true, where: { terrains: [] }, loot: [] },
  ...raidMonsters(),
  // Страж руин (слой 9d-2): живёт в данже на месте заброшенных построек; здоровье — общее.
  ruin_guardian: { hp: 0, raid: true, damage: 8, armor: 3, habit: 'melee', where: { terrains: [] }, loot: [] },
  // Пень (GDD §3.5.7): «монстр» Задиры и Менестреля. Не бьёт, крепкий, бой — не дольше 10 раундов;
  // обычная охота его не находит. drawLoot — добыча, если продержался все раунды, но не победил.
  stump: { hp: 200, damage: 0, armor: 3, habit: 'block', maxRounds: 10, where: { terrains: [] }, loot: [{ item: 'wood', min: 3, max: 3 }], drawLoot: [{ item: 'wood', min: 1, max: 1 }] }
});

/**
 * Рейд-боссы (GDD §3.6.1; техдизайн слоя 6, §2): не встречаются на охоте (where пуст), здоровье —
 * общее, в raid_bosses. *_young — слабые боссы стартовой зоны (урон ×0.25).
 */
function raidMonsters() {
  const base = {
    thorn_giant: { damage: 6, armor: 1, habit: 'melee' },
    // У каждого ресурса — свой босс (2026-12-26): ягоды, зерно, лён, грибы, тростник, камень.
    jam_giant:      { damage: 6, armor: 0, habit: 'ranged' },
    grain_colossus: { damage: 7, armor: 1, habit: 'melee' },
    linen_mummy:    { damage: 6, armor: 2, habit: 'block' },
    amanita_baron:  { damage: 7, armor: 1, habit: 'ranged' },
    reed_lurker:    { damage: 7, armor: 1, habit: 'ranged' },
    grumpy_boulder: { damage: 8, armor: 5, habit: 'block' },
    clay_golem:  { damage: 7, armor: 4, habit: 'block' },
    old_oak:     { damage: 8, armor: 3, habit: 'block' },
    river_pike:  { damage: 9, armor: 1, habit: 'ranged' },
    ore_golem:   { damage: 10, armor: 5, habit: 'block' },
    // Выбитая дичь — босс по тому, кого били чаще (GAME.bosses).
    pack_leader:  { damage: 9, armor: 2, habit: 'melee' },
    beetle_queen: { damage: 8, armor: 4, habit: 'block' },
    toad_queen:   { damage: 9, armor: 1, habit: 'ranged' },
    giant_crab:   { damage: 9, armor: 5, habit: 'block' }
  };
  const out = {};
  for (const [key, m] of Object.entries(base)) {
    const boss = { hp: 0, raid: true, where: { terrains: [] }, loot: [] };
    out[key] = { ...boss, ...m };
    out[`${key}_young`] = { ...boss, ...m, damage: Math.max(1, Math.round(m.damage * 0.25)), armor: Math.round(m.armor * 0.25) };
  }
  return out;
}

const COMBAT = Object.freeze({
  actions: ['melee', 'ranged', 'block'],
  // Треугольник: ключ сильнее значения (натиск > защита > плевок > натиск).
  beats: { melee: 'block', block: 'ranged', ranged: 'melee' },
  winMultiplier: 1.5,
  loseMultiplier: 0.5,
  baseDamage: 5,
  practicePerDamage: 20,   // урон + практика / 20
  staminaCost: { melee: 5, ranged: 5, block: 2 },
  tiredBlockRestore: 5,    // не хватает ⚡ на атаку — блок бесплатный и возвращает столько ⚡ (GDD §3.12.2)
  habitChance: 0.6,
  fleeChance: 0.5,        // база бегства; навык «Бегство» — +1 п. п. за fleePracticePerPoint практики
  fleePracticePerPoint: 10,
  fleeChanceMax: 0.8,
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

// Встреча с боссом на охоте (GDD §3.6.1): на территории с живым рейд-боссом или стражем руин охота
// может вывести прямо на него. Шанс 25 %, «Скрытность» снижает его до 5 % (−0,02 % за единицу
// практики); прокрался мимо — «Скрытность» растёт.
const BOSS_ENCOUNTER = Object.freeze({ chance: 0.25, minChance: 0.05, perPractice: 0.0002, skill: 'stealth' });

// Поиск зверя (GDD §3.6.1): охота начинается с занятия; при дефиците дичи — дольше (×SCARCITY.time).
const HUNT_SEARCH = Object.freeze({ minutes: 3 });

module.exports = { MONSTERS, COMBAT, DEATH, HEALTH, BOSS_ENCOUNTER, HUNT_SEARCH };
