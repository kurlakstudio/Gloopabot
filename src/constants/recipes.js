'use strict';

// Рецепты подслоя 2a — готовка без мастерских (техдизайн слоя 2, §7).
// Инструменты, оружие, одежда — 2b.

const RECIPES = Object.freeze({
  baked_mushrooms: { skill: 'cooking', minutes: 3, inputs: { mushrooms: 2 }, output: 'baked_mushrooms' },
  fried_fish:      { skill: 'cooking', minutes: 4, inputs: { fish: 1 },      output: 'fried_fish' },
  berry_mix:       { skill: 'cooking', minutes: 3, inputs: { berries: 3, herbs: 1 }, output: 'berry_mix' },
  flatbread:       { skill: 'cooking', minutes: 4, inputs: { wild_grain: 3 },   output: 'flatbread' }
});

const INVENTORY = Object.freeze({ baseSlots: 12, baseWeightKg: 30 });

module.exports = { RECIPES, INVENTORY };
