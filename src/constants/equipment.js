'use strict';

// Снаряжение (GDD §3.13.1): два набора, слоты парами «боевой / цивильный».
// Подслой 2b заводит предметы в части слотов; остальные — в следующих обновлениях.

const SLOTS = Object.freeze({
  combat: ['helmet', 'armor', 'boots', 'amulet', 'wings', 'weapon', 'skin'],
  civil: ['hat', 'clothing', 'shoes', 'talisman', 'tentacles', 'tool', 'appearance']
});

// Свойства снаряжения (GDD §3.13.1). indestructible — «неразрушимое»: на нуле не действует, но не исчезает.
// Подпись — gear.prop_<ключ>. Новые и случайные свойства — позже.
const GEAR_PROPS = Object.freeze(['indestructible']);

// Предметы снаряжения: слот, прочность (максимум), эффекты, props — свойства.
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
  // Медно-кожаный доспех (GDD §3.9.9, решение владельца 2026-12-31): между кожаным (3) и глиняным панцирем босса (5).
  copper_hide_armor: { slot: 'armor', durability: 120, armor: 4, repair: { material: 'coin_copper', full: 15, skill: 'smithing' } },
  linen_shirt:  { slot: 'clothing', durability: 80, gatherSpeed: { foraging: 0.9 }, repair: { material: 'linen_cloth', full: 2, skill: 'weaving' } },
  // Льняные вещи ткацкой (GDD §3.9.9, решение владельца 2026-12-26): слабее похожих вещей с рейд-боссов.
  linen_kerchief: { slot: 'hat',     durability: 80, gatherSpeed: { fishing: 0.9 },     repair: { material: 'linen_cloth', full: 1, skill: 'weaving' } },
  linen_mittens: { slot: 'tentacles', durability: 80, gatherSpeed: { woodcutting: 0.9 }, repair: { material: 'linen_cloth', full: 1, skill: 'weaving' } },
  linen_cloak:  { slot: 'clothing', durability: 200, moveSpeed: 0.95,                  repair: { material: 'linen_cloth', full: 2, skill: 'weaving' } },
  // Хитиновые черевички (решение владельца 2026-12-13): +10 % к скорости странствий — шаг −10 % времени.
  chitin_shoes: { slot: 'shoes', durability: 200, moveSpeed: 0.9, repair: { material: 'chitin', full: 2, skill: 'tanning' } },
  // Вещи с рейд-боссов (GDD §3.13.1): только добыть; fixedDurability — качество прочность не умножает.
  ent_club:   { slot: 'weapon', durability: 120, fixedDurability: true, props: ['indestructible'], damage: { melee: 7 },            repair: { material: 'wood', full: 8, skill: 'carpentry' } },
  pack_claws: { slot: 'weapon', durability: 120, fixedDurability: true, props: ['indestructible'], damage: { melee: 5 }, armor: 1,  repair: { material: 'hide', full: 5, skill: 'tanning' } },
  pike_maw:   { slot: 'weapon', durability: 120, fixedDurability: true, props: ['indestructible'], damage: { ranged: 5 },           repair: { material: 'fish', full: 8, skill: 'tanning' } },
  clay_shell: { slot: 'armor',  durability: 100, fixedDurability: true, props: ['indestructible'], armor: 5,                        repair: { material: 'clay', full: 8, skill: 'carpentry' } },
  bush_hat:   { slot: 'hat',    durability: 120, fixedDurability: true, props: ['indestructible'], gatherSpeed: { foraging: 0.8 },  repair: { material: 'herbs', full: 8, skill: 'weaving' } },
  ore_pick:   { slot: 'tool',   durability: 250, fixedDurability: true, props: ['indestructible'], tool: { skill: 'mining' }, gatherSpeed: { mining: 0.65 },
                repair: { material: 'coin_copper', full: 30, skill: 'smithing' } },
  queen_shoes: { slot: 'shoes', durability: 300, fixedDurability: true, props: ['indestructible'], moveSpeed: 0.85,                 repair: { material: 'chitin', full: 4, skill: 'tanning' } },
  toad_cloak: { slot: 'clothing', durability: 120, fixedDurability: true, props: ['indestructible'], gatherSpeed: { fishing: 0.8 }, repair: { material: 'reed', full: 8, skill: 'weaving' } },
  crab_claw:  { slot: 'weapon', durability: 120, fixedDurability: true, props: ['indestructible'], damage: { block: 4 },            repair: { material: 'stone', full: 6, skill: 'carpentry' } },
  berry_amulet:  { slot: 'amulet',    durability: 120, fixedDurability: true, props: ['indestructible'], damage: { ranged: 2 }, repair: { material: 'berries', full: 8, skill: 'carpentry' } },
  straw_wings:   { slot: 'wings',     durability: 120, fixedDurability: true, props: ['indestructible'], damage: { melee: 2 }, repair: { material: 'wild_grain', full: 8, skill: 'weaving' } },
  linen_wraps:   { slot: 'tentacles', durability: 120, fixedDurability: true, props: ['indestructible'], gatherSpeed: { woodcutting: 0.85 }, repair: { material: 'flax', full: 8, skill: 'weaving' } },
  baron_cap:     { slot: 'helmet',    durability: 120, fixedDurability: true, props: ['indestructible'], damage: { ranged: 1 }, armor: 1, repair: { material: 'mushrooms', full: 8, skill: 'tanning' } },
  reed_boat:     { slot: 'talisman',  durability: 300, fixedDurability: true, props: ['indestructible'], moveSpeed: 0.92, repair: { material: 'reed', full: 8, skill: 'carpentry' } },
  boulder_boots: { slot: 'boots',     durability: 120, fixedDurability: true, props: ['indestructible'], damage: { block: 2 }, repair: { material: 'stone', full: 8, skill: 'carpentry' } }
});

// Качество снаряжения (GDD §3.13.3): power — множитель урона, брони и ускорения, durability — прочности.
// 4 и 5 (🔴, 🟠) пока не выдаются никому — числа как у 🔵.
const GEAR_QUALITY = Object.freeze({
  1: Object.freeze({ power: 1, durability: 1 }),
  2: Object.freeze({ power: 1.1, durability: 1.25 }),
  3: Object.freeze({ power: 1.25, durability: 1.5 }),
  4: Object.freeze({ power: 1.25, durability: 1.5 }),
  5: Object.freeze({ power: 1.25, durability: 1.5 })
});

// Починка: каждая снижает максимум прочности на 5 % — вечных вещей нет; занимает время.
const REPAIR = Object.freeze({ maxLoss: 0.05, minutes: 5 });

// Износ (GDD §3.13.1). Бой (оружие, доспех) и шаг (обувь) — perUse за раз. Добыча — по времени
// работы: 1 за gatherMinutes игровых минут, но не больше perUse за попытку.
const WEAR = Object.freeze({ perUse: 1, gatherMinutes: 10 });

module.exports = { SLOTS, GEAR_PROPS, GEAR, GEAR_QUALITY, WEAR, REPAIR };
