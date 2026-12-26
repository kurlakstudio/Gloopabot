'use strict';

// Рецепты без мастерских (техдизайн слоя 2, §7): готовка (2a), снаряжение (2b), кузнечество (6b).

const RECIPES = Object.freeze({
  baked_mushrooms: { skill: 'cooking', minutes: 3, inputs: { mushrooms: 2 }, output: 'baked_mushrooms' },
  fried_fish:      { skill: 'cooking', minutes: 4, inputs: { fish: 1 },      output: 'fried_fish' },
  berry_mix:       { skill: 'cooking', minutes: 3, inputs: { berries: 3, herbs: 1 }, output: 'berry_mix' },
  flatbread:       { skill: 'cooking', minutes: 4, inputs: { wild_grain: 3 },   output: 'flatbread' },
  fried_meat:      { skill: 'cooking', minutes: 5, inputs: { meat: 1 },         output: 'fried_meat' },
  // Из фермерских продуктов (GDD §3.9.11)
  bread:           { skill: 'cooking', minutes: 6, inputs: { wheat: 4 }, output: 'bread' },
  fried_eggs:      { skill: 'cooking', minutes: 3, inputs: { egg: 3 }, output: 'fried_eggs' },
  cheese:          { skill: 'cooking', minutes: 8, inputs: { milk: 4 }, output: 'cheese' },
  chicken_soup:    { skill: 'cooking', minutes: 8, inputs: { poultry: 2, herbs: 1 }, output: 'chicken_soup' },
  stew:            { skill: 'cooking', minutes: 8, inputs: { tender_meat: 2, mushrooms: 2 }, output: 'stew' },
  meat_pie:        { skill: 'cooking', minutes: 10, inputs: { wheat: 2, tender_meat: 1, egg: 1 }, output: 'meat_pie' },
  berry_pie:       { skill: 'cooking', minutes: 10, inputs: { wheat: 2, egg: 1, milk: 1, berries: 2 }, output: 'berry_pie' },
  // Не блюдо, а ресурс (GDD §3.13.4): указ «Еда» и самоиграйка его не варят.
  sugar:           { skill: 'cooking', minutes: 8, inputs: { reed: 4, wood: 1 }, output: 'sugar' },
  stone_axe:       { skill: 'carpentry', minutes: 15, inputs: { stone: 2, wood: 2 }, output: 'stone_axe' },
  stone_pick:      { skill: 'carpentry', minutes: 15, inputs: { stone: 3, wood: 2 }, output: 'stone_pick' },
  club:            { skill: 'carpentry', minutes: 10, inputs: { wood: 4 },          output: 'club' },
  reed_hat:        { skill: 'carpentry', minutes: 10, inputs: { reed: 4 },          output: 'reed_hat' },
  // Папирус — материал книг и библиотеки (2026-12-13, решение владельца; лён — только одежда).
  papyrus:         { skill: 'carpentry', minutes: 10, inputs: { reed: 4 },          output: 'papyrus' },
  hide_armor:      { skill: 'tanning',   minutes: 20, inputs: { hide: 3 },          output: 'hide_armor' },
  chitin_shoes:    { skill: 'tanning',   minutes: 15, inputs: { chitin: 4 },        output: 'chitin_shoes' },
  // Кузнечество (слой 6b): медные инструменты быстрее каменных, чинятся медными монетами.
  // Куются из слитков плавильни (GDD §3.9.9, решение владельца 2026-12-26; раньше — прямо из руды).
  copper_pick:     { skill: 'smithing',  minutes: 25, inputs: { copper_ingot: 2, wood: 1 }, output: 'copper_pick' },
  copper_axe:      { skill: 'smithing',  minutes: 25, inputs: { copper_ingot: 2, wood: 2 }, output: 'copper_axe' },
  // Знание «Медное литьё» (слой 9c): без него рецепт закрыт. Был бронзовый меч (до 2026-12-12).
  copper_sword:    { skill: 'smithing',  minutes: 30, inputs: { copper_ingot: 2 }, output: 'copper_sword', knowledge: 'copper_casting' },
  // Ткачество — только в ткацкой (слой 7b).
  linen_cloth:     { skill: 'weaving', minutes: 15, inputs: { flax: 4 }, output: 'linen_cloth', station: 'weaving' },
  linen_shirt:     { skill: 'weaving', minutes: 20, inputs: { linen_cloth: 2 }, output: 'linen_shirt', station: 'weaving' }
});

const INVENTORY = Object.freeze({ baseSlots: 12, baseWeightKg: 30 });

// Грузоподъёмность растёт со «Странствием» (GDD §3.13.2; слой 7c): +1 кг за 20 практики, до +30.
const CARRY = Object.freeze({ kgPerPractice: 1 / 20, maxBonusKg: 30 });

// Перегруз (GDD §3.13.2, решение игрока 2026-12-09): вещи тяжелее грузоподъёмности — шаг по карте
// в stepMultiplier раз дольше, пока слайм не разгрузится. Набрать сверх сумки можно только наградой
// рейда или руин без склада рода (добыча и обмен перегруз не допускают).
const OVERLOAD = Object.freeze({ stepMultiplier: 2 });

module.exports = { RECIPES, INVENTORY, CARRY, OVERLOAD };
