'use strict';

// Сводка по слаймам рода (GDD §8.3): что надето и что в сумке — общая для бота и сайта.

const items = require('../repositories/items');
const gathering = require('../sim/gathering');
const equipment = require('../sim/equipment');

/** Надетое: [{ id, typeKey, slot, durability, durMax }]. */
async function gearOf(db, slimeId) {
  return (await items.listEquipped(db, slimeId)).map((it) => ({
    id: it.id, typeKey: it.type_key, slot: it.equipped_slot,
    durability: equipment.shownDurability(it.durability), durMax: it.durability == null ? null : equipment.maxDurability(it)
  }));
}

/** Сумка: вес, места и содержимое по видам — больше всего сверху. */
async function bagOf(db, slimeId) {
  const [inv, limits] = await Promise.all([items.listInventory(db, slimeId), items.inventoryLimits(db, slimeId)]);
  const load = gathering.inventoryLoad(inv);
  const by = new Map();
  for (const it of inv) by.set(it.type_key, (by.get(it.type_key) || 0) + Number(it.quantity));
  return {
    weight: Math.round(load.weight * 10) / 10, weightMax: limits.baseWeightKg, slots: load.slots, slotsMax: limits.baseSlots,
    items: [...by].map(([typeKey, quantity]) => ({ typeKey, quantity })).sort((a, b) => b.quantity - a.quantity)
  };
}

module.exports = { gearOf, bagOf };
