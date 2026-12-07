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
// armor — характеристика «броня» (GDD §3.12.2).
const GEAR = Object.freeze({
  stone_axe:    { slot: 'tool',     durability: 60, tool: { skill: 'woodcutting' } },
  stone_pick:   { slot: 'tool',     durability: 60, tool: { skill: 'mining' } },
  club:         { slot: 'weapon',   durability: 40, damage: { melee: 3 } },
  reed_hat:     { slot: 'hat',      durability: 50, gatherSpeed: { foraging: 0.9 } },
  hide_armor:   { slot: 'armor',    durability: 50, armor: 3 }
});

// Износ: −1 прочности за каждое использование (добыча — инструмент; бой — оружие и доспех).
const WEAR_PER_USE = 1;

module.exports = { SLOTS, GEAR, WEAR_PER_USE };
