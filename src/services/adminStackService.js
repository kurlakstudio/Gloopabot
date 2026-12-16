'use strict';

// Стопки еды от разных поваров для проверки на стенде (/admin_stacks; баг «не стакается», GDD §3.13.3).
// В сумке выбранного слайма еды этого вида ровно 4 🟢: две порции «сварил он сам» (с классом
// «необычный»), две — без подписи, через обычное добавление в сумку. До правки это были две
// строки, теперь — одна стопка ×4. Повтор — то же. Других слаймов и другие предметы не трогает.

const items = require('../repositories/items');
const { ITEM_TYPES } = require('../constants/items');

const ADMIN_STACKS_DEFAULT = 'fried_meat';
const ADMIN_STACKS_QUALITY = 2; // 🟢 плохое — как у готовки слабым поваром
const ADMIN_STACKS_PORTION = 2;

/** Еда, которую можно выдать. */
function stackableFoods() {
  return Object.keys(ITEM_TYPES).filter((k) => ITEM_TYPES[k].kind === 'food');
}

/** @returns {{ stacks: number, total: number }} сколько строк этой еды в сумке и сколько всего */
async function makeCookedStacks(db, slime, typeKey) {
  const have = (await items.countByType(db, slime.id))[typeKey] || 0;
  if (have) await items.takeFromInventory(db, slime.id, typeKey, have);
  const portion = { typeKey, quantity: ADMIN_STACKS_PORTION, quality: ADMIN_STACKS_QUALITY };
  await items.addToInventory(db, slime.id, { ...portion, rarity: 2, makerSlimeId: slime.id, makerName: slime.name });
  await items.addToInventory(db, slime.id, portion);
  const rows = (await items.listInventory(db, slime.id)).filter((it) => it.type_key === typeKey);
  return { stacks: rows.length, total: rows.reduce((s, it) => s + it.quantity, 0) };
}

module.exports = { makeCookedStacks, stackableFoods, ADMIN_STACKS_DEFAULT, ADMIN_STACKS_QUALITY, ADMIN_STACKS_PORTION };
