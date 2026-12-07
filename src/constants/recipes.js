'use strict';

// Рецепты слоя 2 — без мастерских (техдизайн слоя 2, §7): готовка (2a) и снаряжение (2b).

const RECIPES = Object.freeze({
  baked_mushrooms: { skill: 'cooking', minutes: 3, inputs: { mushrooms: 2 }, output: 'baked_mushrooms' },
  fried_fish:      { skill: 'cooking', minutes: 4, inputs: { fish: 1 },      output: 'fried_fish' },
  berry_mix:       { skill: 'cooking', minutes: 3, inputs: { berries: 3, herbs: 1 }, output: 'berry_mix' },
  flatbread:       { skill: 'cooking', minutes: 4, inputs: { wild_grain: 3 },   output: 'flatbread' },
  fried_meat:      { skill: 'cooking', minutes: 5, inputs: { meat: 1 },         output: 'fried_meat' },
  stone_axe:       { skill: 'carpentry', minutes: 15, inputs: { stone: 2, wood: 2 }, output: 'stone_axe' },
  stone_pick:      { skill: 'carpentry', minutes: 15, inputs: { stone: 3, wood: 2 }, output: 'stone_pick' },
  club:            { skill: 'carpentry', minutes: 10, inputs: { wood: 4 },          output: 'club' },
  reed_hat:        { skill: 'carpentry', minutes: 10, inputs: { reed: 4 },          output: 'reed_hat' },
  hide_armor:      { skill: 'tanning',   minutes: 20, inputs: { hide: 3 },          output: 'hide_armor' }
});

const INVENTORY = Object.freeze({ baseSlots: 12, baseWeightKg: 30 });

module.exports = { RECIPES, INVENTORY };
