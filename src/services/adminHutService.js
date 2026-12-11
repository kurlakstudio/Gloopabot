'use strict';

// Сброс шалашей для проверки на стенде (/admin_huts_reset): у своего рода стройки шалашей
// отменяются, стоящие шалаши разваливаются (содержимое складов и строек пропадает), выбранному
// слайму трава в сумке доводится до n. Повторный вызов — то же состояние. Других родов не трогает.

const land = require('../repositories/land');
const items = require('../repositories/items');

const HUT_HERBS = 30;   // по умолчанию — ровно на один шалаш
const HUT_HERBS_MAX = 300;

/** @returns {{ huts: number, herbs: number }} сколько шалашей снесено и сколько травы в сумке */
async function resetHuts(db, houseId, slimeId, herbs = HUT_HERBS) {
  const huts = await land.listHouseHuts(db, houseId);
  for (const b of huts) {
    await db.query("DELETE FROM items WHERE container_type IN ('storage', 'site') AND container_id = $1", [b.id]);
    await db.query('DELETE FROM shelters WHERE building_id = $1', [b.id]);
    await land.setStatus(db, b.id, b.status === 'site' ? 'cancelled' : 'ruined');
  }
  const have = (await items.countByType(db, slimeId)).herbs || 0;
  if (have < herbs) await items.addToInventory(db, slimeId, { typeKey: 'herbs', quantity: herbs - have });
  else if (have > herbs) await items.takeFromInventory(db, slimeId, 'herbs', have - herbs);
  return { huts: huts.length, herbs };
}

module.exports = { resetHuts, HUT_HERBS, HUT_HERBS_MAX };
