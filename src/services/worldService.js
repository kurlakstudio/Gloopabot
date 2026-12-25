'use strict';

// Запасы ресурсов, истощение и рейд-боссы (GDD §3.6.1; техдизайн слоя 6, §2). Функции работают
// внутри транзакции вызывающего сервиса (добыча, бой).

const players = require('../repositories/players');
const items = require('../repositories/items');
const events = require('../repositories/events');
const reserves = require('../repositories/reserves');
const worldSim = require('../sim/world');
const gathering = require('../sim/gathering');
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
async function gatherBlocker(db, cell, resource, now) {
  if (!worldSim.effectsAt(now).inSeason(resource)) return 'out_of_season';
  if (!cell.territory_id) return null;
  const r = await reserves.lockReserve(db, cell.territory_id, resource);
  return r && r.amount <= 0 ? 'depleted' : null;
}

/**
 * Забрать добытое из запаса территории. Истощил — на территории появляется рейд-босс.
 * @returns {{ taken: number, depleted: boolean, boss: object|null }}
 */
async function takeFromReserve(db, cell, resource, quantity, now) {
  if (!cell.territory_id) return { taken: quantity, depleted: false, boss: null };
  const r = await reserves.lockReserve(db, cell.territory_id, resource);
  if (!r) return { taken: quantity, depleted: false, boss: null };
  const taken = Math.min(quantity, r.amount);
  const left = r.amount - taken;
  if (left > 0 || r.amount === 0) {
    if (taken) await reserves.setReserve(db, cell.territory_id, resource, left);
    return { taken, depleted: r.amount === 0, boss: null, left, max: Number(r.max) };
  }
  await reserves.setReserve(db, cell.territory_id, resource, 0, { depletedAt: now });
  const def = worldSim.raidBossFor(resource, cell.is_starter_zone);
  const bossKey = cell.is_starter_zone ? `${def.key}_young` : def.key;
  const boss = await reserves.spawnBoss(db, { territoryId: cell.territory_id, resource, bossKey, hp: def.hp, at: now });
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
    `SELECT tr.max, t.name_ru, t.name_en FROM territory_reserves tr JOIN territories t ON t.id = tr.territory_id
      WHERE tr.territory_id = $1 AND tr.resource = $2`,
    [boss.territory_id, boss.resource]
  );
  const max = rows[0]?.max || 0;
  if (max) await reserves.setReserve(db, boss.territory_id, boss.resource, max);
  const territory = { ru: rows[0]?.name_ru, en: rows[0]?.name_en };

  const pool = Math.ceil(max * RAID.rewardShare);
  // Награда — сам ресурс; за дичь — мясо (дичь — не предмет).
  const rewardItem = boss.resource === GAME.resource ? GAME.rewardItem : boss.resource;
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
      params: { monster: boss.boss_key, resource: boss.resource, quantity: reward.quantity, stored }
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
  const [best] = await reserves.listDamage(db, boss.id); // по убыванию урона
  await worldFeed.onRaidDefeated(db, { territory }, boss, best ? await players.getSlime(db, best.slime_id) : null);
  return got;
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
  gatherBlocker, takeFromReserve, defeatBoss, territoryNames, scheduleNextSeason, handleSeasonEvent, SEASON_EVENT
};
