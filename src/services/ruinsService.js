'use strict';

// Руины-данжи (GDD §3.9.5; техдизайн слоя 9, §5.5). Функции работают внутри транзакции вызывающего.
// Заброшенные постройки на ничьей земле через 7 дней становятся данжем: страж руин (строка
// raid_bosses с resource = 'ruins'), общее здоровье, лут — склады руин + монеты, по доле урона.

const items = require('../repositories/items');
const treasury = require('../repositories/treasury');
const players = require('../repositories/players');
const events = require('../repositories/events');
const reserves = require('../repositories/reserves');
const gathering = require('../sim/gathering');
const worldFeed = require('./worldFeedService');
const { RUINS } = require('../constants/ruins');

const DAY = 24 * 60 * 60 * 1000;

const names = (t) => ({ territory: { ru: t.name_ru, en: t.name_en } });

async function abandonedOf(db, territoryId) {
  const { rows } = await db.query(
    "SELECT * FROM buildings WHERE territory_id = $1 AND status = 'abandoned' AND upgrade_of IS NULL ORDER BY id", [territoryId]
  );
  return rows;
}

/** Живой страж руин территории (или null). */
async function guardianOf(db, territoryId) {
  const { rows } = await db.query(
    'SELECT * FROM raid_bosses WHERE territory_id = $1 AND resource = $2 AND defeated_at IS NULL', [territoryId, RUINS.resource]
  );
  return rows[0] || null;
}

/** Здоровье стража: 150 за постройку, усадьба и ратуша ×2. */
function guardianHp(buildings) {
  return buildings.reduce((s, b) => s + RUINS.hpPerBuilding * (RUINS.heavy[b.kind] || 1), 0);
}

/** Ничьи территории с руинами старше 7 дней — данжи. @returns сколько появилось */
async function checkRuins(db, now) {
  const { rows } = await db.query(
    `SELECT DISTINCT t.* FROM territories t JOIN buildings b ON b.territory_id = t.id
      WHERE t.owner_house_id IS NULL AND b.status = 'abandoned' AND b.abandoned_at <= $1
        AND NOT EXISTS (SELECT 1 FROM raid_bosses r WHERE r.territory_id = t.id AND r.resource = $2 AND r.defeated_at IS NULL)`,
    [new Date(now.getTime() - RUINS.days * DAY), RUINS.resource]
  );
  for (const t of rows) {
    const hp = guardianHp(await abandonedOf(db, t.id));
    await reserves.spawnBoss(db, { territoryId: t.id, resource: RUINS.resource, bossKey: RUINS.boss, hp, at: now });
    await worldFeed.onRuinsDungeon(db, t);
  }
  return rows.length;
}

/** Землю заняли (усадьба готова) до данжа: заброшенное рушится, содержимое пропадает. */
async function clearOnClaim(db, territoryId) {
  for (const b of await abandonedOf(db, territoryId)) {
    await db.query("DELETE FROM items WHERE container_type = 'storage' AND container_id = $1", [b.id]);
    await db.query("UPDATE buildings SET status = 'ruined', durability = 0 WHERE id = $1", [b.id]);
  }
}

/** Делёж лута по доле урона: по каждому виду — пропорционально, остаток — нанёсшему больше всех. */
function splitLoot(pool, damage) {
  const total = damage.reduce((s, d) => s + Number(d.damage), 0);
  const out = new Map(damage.map((d) => [Number(d.slime_id), []]));
  if (!total) return new Map();
  const top = Number(damage[0].slime_id);
  for (const [typeKey, q] of Object.entries(pool)) {
    let left = q;
    for (const d of damage) {
      const n = Math.floor((q * Number(d.damage)) / total);
      if (n > 0) { out.get(Number(d.slime_id)).push({ typeKey, quantity: n }); left -= n; }
    }
    if (left > 0) {
      const mine = out.get(top);
      const have = mine.find((x) => x.typeKey === typeKey);
      if (have) have.quantity += left; else mine.push({ typeKey, quantity: left });
    }
  }
  return out;
}

/**
 * Страж повержен: лут по доле урона (в сумку, что не влезло — роду), руины рушатся, земля свободна.
 * @returns {Map<slimeId, [{typeKey, quantity}]>}
 */
async function defeat(db, boss, now) {
  await reserves.markDefeated(db, boss.id, now);
  const ruins = await abandonedOf(db, boss.territory_id);
  const pool = {};
  const ids = ruins.map((b) => b.id);
  const { rows: stacks } = await db.query(
    "SELECT type_key, sum(quantity)::int AS q FROM items WHERE container_type = 'storage' AND container_id = ANY($1::bigint[]) GROUP BY type_key",
    [ids]
  );
  for (const s of stacks) pool[s.type_key] = s.q;
  const coins = RUINS.coinPerBuilding;
  pool[coins.coin] = (pool[coins.coin] || 0) + coins.amount * Math.max(1, ruins.length);
  await db.query("DELETE FROM items WHERE container_type = 'storage' AND container_id = ANY($1::bigint[])", [ids]);
  await db.query("UPDATE buildings SET status = 'ruined', durability = 0 WHERE id = ANY($1::bigint[])", [ids]);

  const { rows: [t] } = await db.query('SELECT * FROM territories WHERE id = $1', [boss.territory_id]);
  const got = splitLoot(pool, await reserves.listDamage(db, boss.id));
  const houseService = require('./houseService');
  for (const [slimeId, loot] of got) {
    const owner = await players.getSlimeOwner(db, slimeId);
    const inv = await items.listInventory(db, slimeId);
    const limits = await items.inventoryLimits(db, slimeId);
    for (const l of loot) {
      // Монеты — сразу в казну (GDD §4.4.1); вещи, что не влезли в сумку, — на свой склад территории.
      let q = l.quantity;
      while (q > 0 && !treasury.isCoin(l.typeKey) && gathering.inventoryFits(inv, l.typeKey, q, limits)) q -= 1; // вернёт причину, пока не влезает
      if (q > 0) {
        await items.addToInventory(db, slimeId, { typeKey: l.typeKey, quantity: q });
        inv.push({ type_key: l.typeKey, quantity: q });
      }
      // Не влезло: свой склад — туда, нет — слайму сверх сумки (перегруз, GDD §3.13.2, §4.4.2).
      if (l.quantity > q) await houseService.overflow(db, { id: slimeId, house_id: owner.house_id }, null, l.typeKey, [{ quantity: l.quantity - q, quality: 3 }]);
    }
    const slime = await players.getSlime(db, slimeId);
    await events.addJournalEntry(db, { houseId: owner.house_id, slimeId, type: 'ruins.win', params: { loot } });
    await events.enqueueMessage(db, {
      chatId: owner.user_id,
      payload: {
        key: 'ruins.victory', slimeId: slime.id, params: { name: slime.name }, localized: names(t), lists: { loot },
        joke: { key: 'journal.fight_win_ruin_guardian', fallback: 'journal.ruins_win', i: Math.floor(Math.random() * 1e6) }
      }
    });
  }
  const [best] = await reserves.listDamage(db, boss.id); // больше всех урона — в летопись
  await worldFeed.onRuinsCleared(db, t, best ? await players.getSlime(db, best.slime_id) : null);
  return got;
}

module.exports = { RUINS, abandonedOf, guardianOf, guardianHp, checkRuins, clearOnClaim, splitLoot, defeat };
