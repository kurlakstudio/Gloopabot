'use strict';

// Мир внутри страны (GDD §6.3.1): на земле своей страны роды одной страны не нападают друг на
// друга — ни ПК, ни разбоя. Исключение — роды по разные стороны идущей войны (мятеж, спор о титуле).

const world = require('../repositories/world');
const land = require('../repositories/land');
const knowledge = require('./knowledgeService');
const warService = require('./warService');

/**
 * Кого род не может тронуть на клетке.
 * @param {{ q, r, house_id }} slime нападающий
 * @returns {Promise<(houseId) => Promise<boolean>>} true — род под защитой общей страны
 */
async function peaceAt(db, slime) {
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  const t = cell?.territory_id ? await land.getTerritory(db, cell.territory_id) : null;
  if (!t?.owner_house_id) return async () => false;
  const ruler = Number(await knowledge.rulerOf(db, slime.house_id));
  if (Number(await knowledge.rulerOf(db, t.owner_house_id)) !== ruler) return async () => false;
  const known = new Map();
  return async (houseId) => {
    const id = Number(houseId);
    if (id === Number(slime.house_id)) return false; // свой род — отдельный отказ
    if (!known.has(id)) known.set(id, Number(await knowledge.rulerOf(db, id)) === ruler && !(await warService.atWar(db, slime.house_id, id)));
    return known.get(id);
  };
}

module.exports = { peaceAt };
