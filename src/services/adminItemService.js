'use strict';

// Предметы в сумку для проверки на стенде (/admin_item): у выбранного слайма предмета ровно n
// (не хватает — добавить, лишнее — забрать). Повторный вызов — то же состояние. Только ресурсы и
// еда (стопки), снаряжение и монеты — нет. Других слаймов не трогает.

const items = require('../repositories/items');
const { ITEM_TYPES } = require('../constants/items');

const ADMIN_ITEM_DEFAULT = 10;
const ADMIN_ITEM_MAX = 300;
const ADMIN_ITEM_KINDS = new Set(['resource', 'food']);

/** Ключи предметов, которые можно выдать. */
function giveableItems() {
  return Object.keys(ITEM_TYPES).filter((k) => ADMIN_ITEM_KINDS.has(ITEM_TYPES[k].kind));
}

/** @returns {number} сколько предмета теперь в сумке */
async function setBagItem(db, slimeId, typeKey, n) {
  const have = (await items.countByType(db, slimeId))[typeKey] || 0;
  if (have < n) await items.addToInventory(db, slimeId, { typeKey, quantity: n - have });
  else if (have > n) await items.takeFromInventory(db, slimeId, typeKey, have - n);
  return n;
}

module.exports = { setBagItem, giveableItems, ADMIN_ITEM_DEFAULT, ADMIN_ITEM_MAX };
