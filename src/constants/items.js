'use strict';

// Каталог типов предметов (техдизайн слоя 2, §4, §6, §7). Экземпляры — в таблице items.
// kind: resource | food | gear. Съедобность — наличие ключа в FOODS (сырые ягоды тоже едят).
// Снаряжение (gear) — слоты и эффекты в constants/equipment.js.

const ITEM_TYPES = Object.freeze({
  // Ресурсы
  berries:    { kind: 'resource', weight: 0.1 },
  herbs:      { kind: 'resource', weight: 0.1 },
  wild_grain: { kind: 'resource', weight: 0.2 },
  flax:       { kind: 'resource', weight: 0.2 },
  mushrooms:  { kind: 'resource', weight: 0.1 },
  reed:       { kind: 'resource', weight: 0.3 },
  clay:       { kind: 'resource', weight: 1.0 },
  wood:       { kind: 'resource', weight: 2.0 },
  fish:       { kind: 'resource', weight: 0.5 },
  stone:      { kind: 'resource', weight: 3.0 },
  tin_ore:    { kind: 'resource', weight: 3.0 },
  copper_ore: { kind: 'resource', weight: 3.0 },
  // Добыча с монстров (охота)
  meat:       { kind: 'resource', weight: 1.0 },
  hide:       { kind: 'resource', weight: 1.5 },
  chitin:     { kind: 'resource', weight: 0.3 },
  // Снаряжение (подслой 2b)
  stone_axe:  { kind: 'gear', weight: 2.5 },
  stone_pick: { kind: 'gear', weight: 3.0 },
  club:       { kind: 'gear', weight: 2.0 },
  reed_hat:   { kind: 'gear', weight: 0.5 },
  hide_armor: { kind: 'gear', weight: 4.0 },
  // Еда (готовка)
  baked_mushrooms: { kind: 'food', weight: 0.2 },
  fried_fish:      { kind: 'food', weight: 0.4 },
  berry_mix:       { kind: 'food', weight: 0.3 },
  flatbread:       { kind: 'food', weight: 0.3 },
  fried_meat:      { kind: 'food', weight: 0.5 }
});

// Еда: бонусы к максимуму здоровья и выносливости (GDD §3.5.2). Сырые ягоды тоже едят.
const FOODS = Object.freeze({
  berries:         { hp: 5,  stamina: 10 },
  baked_mushrooms: { hp: 10, stamina: 10 },
  fried_fish:      { hp: 20, stamina: 5 },
  berry_mix:       { hp: 0,  stamina: 20 },
  flatbread:       { hp: 15, stamina: 10 },
  fried_meat:      { hp: 25, stamina: 0 }
});

module.exports = { ITEM_TYPES, FOODS };
