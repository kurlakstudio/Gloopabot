'use strict';

// Запасы ресурсов, истощение и рейд-боссы (GDD §3.6.1; техдизайн слоя 6, §2). Функции работают
// внутри транзакции вызывающего сервиса (добыча, бой).

const players = require('../repositories/players');
const items = require('../repositories/items');
const events = require('../repositories/events');
const reserves = require('../repositories/reserves');
const worldSim = require('../sim/world');
const gathering = require('../sim/gathering');
const processing = require('../sim/processing');
const equipment = require('../sim/equipment');
const { createRng } = require('../sim/rng');
const worldFeed = require('./worldFeedService');
const digestSim = require('../sim/digest');
const { RAID, GAME } = require('../constants/world');

/** Названия территории клетки для ленты и сообщений. */
function territoryNames(cell) {
  return { territory: { ru: cell.territory_ru, en: cell.territory_en } };
}

/**
 * Можно ли добывать ресурс здесь и сейчас. @returns {string|null} причина отказа:
 * out_of_season — не сезон; depleted — запас территории истощён.
 */
/**
 * Почему ресурс на клетке сейчас не добыть: не сезон, запас истощён; slime (АФК, самоиграйка,
 * указ) — ещё и claimed: осталось не больше, чем уже добывают слаймы его рода («последнее не
 * делят», GDD §3.6.1). @returns {'out_of_season'|'depleted'|'claimed'|null}
 */
async function gatherBlocker(db, cell, resource, now, { slime = null } = {}) {
  if (!worldSim.effectsAt(now).inSeason(resource)) return 'out_of_season';
  if (!cell.territory_id) return null;
  const r = await reserves.lockReserve(db, cell.territory_id, resource);
  if (!r) return null;
  if (r.amount <= 0) return 'depleted';
  if (slime?.house_id) {
    const busy = await reserves.countHouseGatherers(db, { territoryId: cell.territory_id, resource, houseId: slime.house_id, exceptSlimeId: slime.id ?? null });
    if (busy > 0 && Number(r.amount) <= busy) return 'claimed';
  }
  return null;
}

/**
 * Перерабатывающая постройка готова (GDD §3.9.9): навсегда губит один случайный ресурс своей клетки.
 * @returns {string|null} что погубила; null — губить нечего
 */
async function spoilBy(db, building, random = Math.random) {
  const { rows: [cell] } = await db.query('SELECT terrain, spoiled FROM cells WHERE q = $1 AND r = $2', [building.q, building.r]);
  const resource = cell ? processing.pickSpoiled(random, cell.terrain, cell.spoiled) : null;
  if (resource) await reserves.spoilCell(db, { territoryId: building.territory_id, q: building.q, r: building.r, resource });
  return resource;
}

/** Фермерская постройка губит все ресурсы своей клетки (GDD §3.9.11); дичь не в счёт. @returns {string[]} */
async function spoilAll(db, building) {
  const { rows: [cell] } = await db.query('SELECT terrain, spoiled FROM cells WHERE q = $1 AND r = $2', [building.q, building.r]);
  const list = cell ? gathering.gatherablesAt(cell.terrain, { spoiled: cell.spoiled }) : [];
  for (const resource of list) await reserves.spoilCell(db, { territoryId: building.territory_id, q: building.q, r: building.r, resource });
  return list;
}

/** Разбудить босса истощённого ресурса; у дичи — по тому, кого здесь били чаще. boss = null — уже жив. */
async function wakeBoss(db, territoryId, resource, isStarterZone, now, { hp = null } = {}) {
  const game = resource === GAME.resource ? worldSim.gameBossOf(await reserves.takeKills(db, territoryId)) : null;
  const def = worldSim.raidBossFor(resource, isStarterZone, game);
  const bossKey = isStarterZone ? `${def.key}_young` : def.key;
  return { bossKey, boss: await reserves.spawnBoss(db, { territoryId, resource, bossKey, hp: hp || def.hp, at: now }) };
}

/**
 * Забрать добытое из запаса территории. Истощил — на территории появляется рейд-босс.
 * killed — кого победили на охоте: счёт по видам решает, чей босс придёт (GDD §3.6.1). Пишется под
 * блокировкой запаса — иначе взаимная блокировка с егерем, который в этот миг добирает дичь.
 * @returns {{ taken: number, depleted: boolean, boss: object|null }}
 */
async function takeFromReserve(db, cell, resource, quantity, now, { killed = null } = {}) {
  if (!cell.territory_id) return { taken: quantity, depleted: false, boss: null };
  const r = await reserves.lockReserve(db, cell.territory_id, resource);
  if (!r) return { taken: quantity, depleted: false, boss: null };
  if (killed) await reserves.countKill(db, cell.territory_id, killed, now);
  const taken = Math.min(quantity, r.amount);
  const left = r.amount - taken;
  if (left > 0 || r.amount === 0) {
    if (taken) await reserves.setReserve(db, cell.territory_id, resource, left);
    return { taken, depleted: r.amount === 0, boss: null, left, max: Number(r.max) };
  }
  await reserves.setReserve(db, cell.territory_id, resource, 0, { depletedAt: now });
  const { boss, bossKey } = await wakeBoss(db, cell.territory_id, resource, cell.is_starter_zone, now);
  if (boss) {
    await worldFeed.onRaidSpawn(db, territoryNames(cell), bossKey, resource, cell.territory_id);
  }
  return { taken, depleted: true, boss };
}

/**
 * Босс повержен: запас восстанавливается, участники получают награду по доле урона.
 * @returns {Map<number, number>} slimeId → сколько ресурса получил
 */
async function defeatBoss(db, boss, now, rng = createRng((now.getTime() ^ Number(boss.id)) >>> 0)) {
  await reserves.markDefeated(db, boss.id, now);
  // Максимум — с учётом добывающей постройки, появившейся, пока запас был истощён (GDD §3.9.4).
  await reserves.lockReserve(db, boss.territory_id, boss.resource);
  const { rows } = await db.query(
    // Запаса может уже не быть: последнюю клетку ресурса погубила переработка (GDD §3.9.9).
    `SELECT tr.max, t.name_ru, t.name_en FROM territories t LEFT JOIN territory_reserves tr ON tr.territory_id = t.id AND tr.resource = $2
      WHERE t.id = $1`,
    [boss.territory_id, boss.resource]
  );
  const max = rows[0]?.max || 0;
  if (max) await reserves.setReserve(db, boss.territory_id, boss.resource, max);
  const territory = { ru: rows[0]?.name_ru, en: rows[0]?.name_en };

  const pool = Math.ceil(max * RAID.rewardShare);
  const rewardItem = worldSim.raidRewardItem(boss.resource, boss.boss_key);
  const got = new Map();
  for (const reward of worldSim.raidRewards(await reserves.listDamage(db, boss.id), pool)) {
    // В сумку — сколько влезет; остальное не пропадает — на склад рода (иначе в запас рода).
    const inv = await items.listInventory(db, reward.slimeId);
    let q = reward.quantity;
    const limits = await items.inventoryLimits(db, reward.slimeId);
    while (q > 0 && gathering.inventoryFits(inv, rewardItem, q, limits)) q -= 1;
    // Качество — природное, по единице (GDD §3.13.3); в сумку — сколько влезет, начиная с лучших.
    const parts = gathering.rollNaturalQuality(rng, reward.quantity).reverse();
    const bagParts = gathering.splitParts(parts, q);
    for (const p of bagParts.taken) await items.addToInventory(db, reward.slimeId, { typeKey: rewardItem, quantity: p.quantity, quality: p.quality });
    const slime = await players.getSlime(db, reward.slimeId);
    const owner = await players.getSlimeOwner(db, reward.slimeId);
    // Не влезло: есть склад рода — туда, нет — слайму сверх сумки (перегруз, GDD §3.13.2).
    const rest = reward.quantity - q;
    const where = rest > 0 ? await require('./houseService').overflow(db, slime, boss.territory_id, rewardItem, bagParts.rest) : null;
    const stored = where === 'storage' ? rest : 0;
    const overloaded = where === 'bag';
    got.set(Number(reward.slimeId), overloaded ? reward.quantity : q);
    await events.addJournalEntry(db, {
      houseId: owner.house_id, slimeId: reward.slimeId, type: 'raid.win',
      params: { monster: boss.boss_key, resource: boss.resource, item: rewardItem, quantity: reward.quantity, stored }
    });
    await events.enqueueMessage(db, {
      chatId: owner.user_id,
      payload: {
        key: stored > 0 ? 'raid.victory_stored' : overloaded ? 'raid.victory_overload' : 'raid.victory', slimeId: slime.id,
        params: { name: slime.name, quantity: reward.quantity, bag: q, stored }, localized: { territory },
        keys: { boss: `monster.${boss.boss_key}`, monster: `monster.${boss.boss_key}`, resource: `item.${rewardItem}` },
        // Шутка победы над этим боссом — та же, что в бою и в сводке.
        joke: { key: `journal.fight_win_${digestSim.monsterJokeKind(boss.boss_key)}`, fallback: 'journal.fight_win', i: Math.floor(Math.random() * 1e6) }
      }
    });
  }
  // В летопись — и кто нанёс больше всех урона.
  const damage = await reserves.listDamage(db, boss.id); // по убыванию урона
  await giveTrophy(db, boss, worldSim.rollTrophy(rng, boss.boss_key, damage));
  const [best] = damage;
  await worldFeed.onRaidDefeated(db, { territory }, boss, best ? await players.getSlime(db, best.slime_id) : null);
  return got;
}

/** Вещь с босса — в сумку; не влезла — на склад рода здесь, нет склада — в сумку сверх меры (GDD §3.6.1). */
async function giveTrophy(db, boss, trophy) {
  if (!trophy) return;
  const { typeKey, slimeId } = trophy;
  const slime = await players.getSlime(db, slimeId);
  const owner = await players.getSlimeOwner(db, slimeId);
  const full = gathering.inventoryFits(await items.listInventory(db, slimeId), typeKey, 1, await items.inventoryLimits(db, slimeId));
  const storage = full ? await require('./houseService').storageOn(db, slime.house_id, boss.territory_id, typeKey) : null;
  const itemId = await items.addGear(db, slimeId, {
    typeKey, quality: RAID.trophyQuality, durability: equipment.fullDurability(typeKey, RAID.trophyQuality)
  });
  if (storage) await db.query("UPDATE items SET container_type = 'storage', container_id = $2 WHERE id = $1", [itemId, storage.id]);
  await events.addJournalEntry(db, {
    houseId: owner.house_id, slimeId, type: 'raid.trophy', params: { monster: boss.boss_key, item: typeKey, stored: Boolean(storage) }
  });
  await events.enqueueMessage(db, {
    chatId: owner.user_id,
    payload: {
      key: storage ? 'raid.trophy_stored' : 'raid.trophy', slimeId, params: { name: slime.name },
      keys: { boss: `monster.${boss.boss_key}`, item: `item.${typeKey}` }
    }
  });
}

// ── Смена сезона ──────────────────────────────────────────────────────────────
// Сезон — чистая функция времени; событие только объявляет смену в ленте мира.

const SEASON_EVENT = 'world.season';

/** Поставить объявление следующего сезона, если его нет (запуск worker'а). */
async function scheduleNextSeason(db, now) {
  const { rows } = await db.query("SELECT 1 FROM scheduled_events WHERE type = $1 AND status = 'pending' LIMIT 1", [SEASON_EVENT]);
  if (rows.length) return false;
  await events.scheduleEvent(db, { type: SEASON_EVENT, dueAt: worldSim.nextSeasonStart(now), payload: {} });
  return true;
}

/** Обработчик `world.season`: объявление в ленте и следующее событие. */
async function handleSeasonEvent(db, event, now) {
  const season = worldSim.seasonAt(new Date(new Date(event.due_at).getTime() + 1000)).key;
  await worldFeed.onSeason(db, season);
  await events.scheduleEvent(db, { type: SEASON_EVENT, dueAt: worldSim.nextSeasonStart(new Date(Math.max(now.getTime(), new Date(event.due_at).getTime()) + 1000)), payload: {} });
  return 'done';
}

module.exports = {
  gatherBlocker, spoilBy, spoilAll, wakeBoss, takeFromReserve, defeatBoss, territoryNames, scheduleNextSeason, handleSeasonEvent, SEASON_EVENT
};
