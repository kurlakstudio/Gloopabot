'use strict';

// Снаряжение (GDD §3.13.1): два набора, слоты парами «боевой / цивильный».
// Подслой 2b заводит предметы в части слотов; остальные — в следующих обновлениях.

const SLOTS = Object.freeze({
  combat: ['helmet', 'armor', 'boots', 'amulet', 'wings', 'weapon', 'skin'],
  civil: ['hat', 'clothing', 'shoes', 'talisman', 'tentacles', 'tool', 'appearance']
});

// Предметы снаряжения: слот, прочность (максимум), эффекты.
// tool.skill — ускоряет добычу этим навыком (без инструмента дерево и руда вдвое дольше);
// gatherSpeed — множитель времени добычи навыком; damage — бонус урона действию;
// armor — характеристика «броня» (GDD §3.12.2); moveSpeed — множитель времени шага по карте
// (изнашивается на каждом шаге).
// repair — починка (GDD §4.2; слой 6b): материал, из которого предмет сделан, сколько его на
// полную починку и навык мастера. Металл чинится монетами того же металла. Потраченное уничтожается.
const GEAR = Object.freeze({
  stone_axe:    { slot: 'tool',   durability: 60,  tool: { skill: 'woodcutting' }, repair: { material: 'stone', full: 2, skill: 'carpentry' } },
  stone_pick:   { slot: 'tool',   durability: 60,  tool: { skill: 'mining' },      repair: { material: 'stone', full: 3, skill: 'carpentry' } },
  club:         { slot: 'weapon', durability: 40,  damage: { melee: 3 },           repair: { material: 'wood', full: 4, skill: 'carpentry' } },
  reed_hat:     { slot: 'hat',    durability: 50,  gatherSpeed: { foraging: 0.9 }, repair: { material: 'reed', full: 4, skill: 'carpentry' } },
  hide_armor:   { slot: 'armor',  durability: 50,  armor: 3,                       repair: { material: 'hide', full: 3, skill: 'tanning' } },
  copper_pick:  { slot: 'tool',   durability: 150, tool: { skill: 'mining' }, gatherSpeed: { mining: 0.75 },
                  repair: { material: 'coin_copper', full: 20, skill: 'smithing' } },
  copper_axe:   { slot: 'tool',   durability: 150, tool: { skill: 'woodcutting' }, gatherSpeed: { woodcutting: 0.75 },
                  repair: { material: 'coin_copper', full: 20, skill: 'smithing' } },
  copper_sword: { slot: 'weapon', durability: 120, damage: { melee: 6 }, repair: { material: 'coin_copper', full: 15, skill: 'smithing' } },
  linen_shirt:  { slot: 'clothing', durability: 80, gatherSpeed: { foraging: 0.9 }, repair: { material: 'linen_cloth', full: 2, skill: 'weaving' } },
  // Хитиновые черевички (решение владельца 2026-12-13): +10 % к скорости странствий — шаг −10 % времени.
  chitin_shoes: { slot: 'shoes', durability: 200, moveSpeed: 0.9, repair: { material: 'chitin', full: 2, skill: 'tanning' } }
});

// Починка: каждая снижает максимум прочности на 5 % — вечных вещей нет; занимает время.
const REPAIR = Object.freeze({ maxLoss: 0.05, minutes: 5 });

// Износ: −1 прочности за каждое использование (добыча — инструмент; бой — оружие и доспех).
const WEAR_PER_USE = 1;

module.exports = { SLOTS, GEAR, WEAR_PER_USE, REPAIR };
