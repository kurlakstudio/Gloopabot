'use strict';

// Снаряжение слайма (GDD §3.13.1): износ с сообщением о поломке, «Надеть лучшее», «Снять всё».

const equipment = require('../sim/equipment');
const gathering = require('../sim/gathering');
const players = require('../repositories/players');
const items = require('../repositories/items');
const events = require('../repositories/events');
const world = require('../repositories/world');
const houseService = require('./houseService');
const { GEAR, WEAR } = require('../constants/equipment');
const { GATHERABLES } = require('../constants/gathering');

class GearError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // cannot
  }
}

/** Износ на amount (по умолчанию — за одно использование); сломалась — исчезает, игроку одно сообщение (и в АФК). */
async function wear(db, slime, worn, amount = WEAR.perUse) {
  const broken = await items.wearItems(db, worn.map((i) => i.id), amount);
  await breakGear(db, slime, broken);
}

/** Штраф гибели: надетое теряет долю share прочности. @returns {{ typeKey, from, to }[]} */
async function wearShare(db, slime, share) {
  const worn = await items.wearEquippedShare(db, slime.id, share, (it) => equipment.fullDurability(it.type_key, it.quality));
  await breakGear(db, slime, worn.filter((w) => w.broke).map((w) => ({ id: w.id, type_key: w.typeKey })));
  return worn.map(({ typeKey, from, to }) => ({ typeKey, from, to }));
}

/** Прочность кончилась (GDD §3.13.1): вещь исчезает, «неразрушимая» остаётся и ждёт починки; о каждой — сообщение. */
async function breakGear(db, slime, broken) {
  if (!broken.length) return;
  const gone = broken.filter((it) => !equipment.hasProp(it.type_key, 'indestructible'));
  await items.removeBroken(db, slime.id, gone.map((it) => it.id), gone.map((it) => GEAR[it.type_key].tool?.skill).find(Boolean) || null);
  const owner = await players.getSlimeOwner(db, slime.id);
  for (const it of broken) {
    const stays = !gone.includes(it);
    await events.enqueueMessage(db, {
      chatId: owner.user_id,
      payload: {
        key: stays ? 'gear.broke' : 'gear.gone', slimeId: slime.id, params: { name: slime.name }, keys: { item: `item.${it.type_key}` },
        buttons: [...(stays && GEAR[it.type_key].repair ? [{ key: 'gear.btn_repair', data: `a:rp:${it.id}` }] : []), { key: 'action.btn_gear', data: 'a:gear' }]
      }
    });
  }
}

/** Надевать и снимать нельзя в бою и погибшему — как по одной вещи. */
async function lockForGear(db, slimeId) {
  const slime = await players.getSlime(db, slimeId, { forUpdate: true });
  if (!slime || slime.state === 'dead' || ['fight', 'dead'].includes(slime.activity?.type)) throw new GearError('cannot');
  return slime;
}

/** Каким инструментом работают на клетке слайма (лесоруб в роще, рудокоп на холмах) — или null. */
async function toolSkillHere(db, slime) {
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  const heavy = gathering.gatherablesAt(cell?.terrain, { town: cell?.is_town, spoiled: cell?.spoiled }).find((k) => GATHERABLES[k].heavy);
  return heavy ? GATHERABLES[heavy].skill : null;
}

/**
 * «Надеть лучшее»: из сумки и своих складов на клетке. Снятое остаётся в сумке.
 * @returns {{ worn: string[], skipped: number }} что надето; skipped — со склада не влезло в сумку
 */
async function wearBest(database, slimeId) {
  return database.transaction(async (db) => {
    const slime = await lockForGear(db, slimeId);
    const options = await items.listInventory(db, slime.id);
    for (const st of await houseService.storagesHere(db, slime)) {
      for (const it of await houseService.listStorage(db, st.id)) options.push({ ...it, storageId: st.id });
    }
    const picks = equipment.pickBest(await items.listEquipped(db, slime.id), options, await toolSkillHere(db, slime));
    const worn = [];
    let skipped = 0;
    for (const it of picks) {
      if (it.storageId) {
        try {
          await houseService.takeFromStorage(db, slime, it.id, 1, it.storageId);
        } catch (err) {
          if (!(err instanceof houseService.HouseError) || err.code !== 'no_room') throw err;
          skipped++;
          continue;
        }
      }
      if (await items.equip(db, slime.id, it.id, GEAR[it.type_key].slot)) worn.push(it.type_key);
    }
    return { worn, skipped };
  });
}

/** «Снять всё» — в сумку. @returns {{ count: number }} */
async function takeOffAll(database, slimeId) {
  return database.transaction(async (db) => {
    const slime = await lockForGear(db, slimeId);
    const worn = await items.listEquipped(db, slime.id);
    for (const it of worn) await items.unequip(db, slime.id, it.equipped_slot);
    return { count: worn.length };
  });
}

module.exports = { wear, wearShare, wearBest, takeOffAll, GearError };
