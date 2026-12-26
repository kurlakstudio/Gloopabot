// Интеграция слоя 6b: кузнечество, починка, прямой обмен, вдохновение на расстоянии
// (техдизайн слоя 6, §4–§6). Нужна DATABASE_URL_TEST (все таблицы в ней очищаются!).

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createTradeService } = require('../../src/services/tradeService');
const { createScheduler } = require('../../src/worker/scheduler');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerLifeHandlers } = require('../../src/handlers/life-handlers');
const { registerTradeHandlers } = require('../../src/handlers/trade-handlers');
const { createCombatService } = require('../../src/services/combatService');
const { ensurePlayer } = require('../../src/services/playerService');
const inspirationRepo = require('../../src/repositories/inspiration');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const equipment = require('../../src/sim/equipment');
const world = require('../../src/repositories/world');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const HOUR = 60 * 60 * 1000;
const zeroRng = { next: () => 0 };

describeDb('слой 6b: деньги и обмен (PostgreSQL)', () => {
  let clock;
  let activity;
  let trade;
  let scheduler;
  let meadow;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, world_firsts, payments, inspiration_activations,
      trades, raid_damage, raid_bosses, territory_reserves, slimes, houses, scheduled_events, cells, territories, districts,
      regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    meadow = (await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE c.terrain = 'meadow' AND t.is_starter_zone ORDER BY abs(c.q) + abs(c.r) LIMIT 1`)).rows[0];
  });

  afterAll(async () => {
    await database.close();
  });

  beforeEach(async () => {
    clock = createFakeClock(NEUTRAL_TIME);
    activity = createActivityService({ database, clock, rngFor: () => zeroRng });
    trade = createTradeService({ database, clock });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, [trade.EXPIRE_EVENT]: trade.handleExpireEvent }
    });
    await database.query('DELETE FROM outbox');
  });

  let nextUser = 7000;
  async function slimeAt(cell) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cell.q, cell.r]);
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  // Сколько у слайма: вещи в сумке, монеты — в казне его рода (GDD §4.4.1).
  const count = async (slimeId, typeKey) => (await items.spendable(database, slimeId))[typeKey] || 0;
  const gear = async (slimeId, typeKey) => (await items.listInventory(database, slimeId)).find((i) => i.type_key === typeKey);
  const finishActivity = async () => { clock.advance(HOUR); await scheduler.runOnce(); };

  test('кузнечество: медная кирка из слитков; починка медными монетами снижает максимум', async () => {
    const s = await slimeAt(meadow);
    await items.addToInventory(database, s.id, { typeKey: 'copper_ingot', quantity: 2 });
    await items.addToInventory(database, s.id, { typeKey: 'wood', quantity: 1 });
    await activity.startCraft(s.id, 'copper_pick');
    await finishActivity();
    const pick = await gear(s.id, 'copper_pick');
    expect(Number(pick.durability)).toBe(equipment.fullDurability('copper_pick', pick.quality));
    expect((await items.getSkill(database, s.id, 'smithing')).practice).toBeGreaterThan(0);

    await database.query('UPDATE items SET durability = 100, quality = 1 WHERE id = $1', [pick.id]);
    await expect(activity.startRepair(s.id, pick.id)).rejects.toMatchObject({ code: 'no_inputs' });
    await items.addToInventory(database, s.id, { typeKey: 'coin_copper', quantity: 10 });

    // Отмена возвращает монеты.
    await activity.startRepair(s.id, pick.id);
    expect(await count(s.id, 'coin_copper')).toBe(3);
    await activity.stop(s.id);
    expect(await count(s.id, 'coin_copper')).toBe(10);

    await activity.startRepair(s.id, pick.id);
    await finishActivity();
    const fixed = await gear(s.id, 'copper_pick');
    expect(Number(fixed.durability)).toBe(142);
    expect(Number(fixed.attrs.max_durability)).toBe(142);
    expect(await count(s.id, 'coin_copper')).toBe(3); // 7 монет уничтожены — сток
    await expect(activity.startRepair(s.id, pick.id)).rejects.toMatchObject({ code: 'nothing_to_repair' });

    // 🔵: в базе — максимум без качества, на вещи — с ним (GDD §3.13.3).
    await database.query("UPDATE items SET durability = 0, quality = 3, attrs = '{}' WHERE id = $1", [pick.id]);
    await items.addToInventory(database, s.id, { typeKey: 'coin_copper', quantity: 20 });
    await activity.startRepair(s.id, pick.id);
    await finishActivity();
    const blue = await gear(s.id, 'copper_pick');
    expect(Number(blue.durability)).toBe(213);
    expect(Number(blue.attrs.max_durability)).toBe(142);
    expect(await count(s.id, 'coin_copper')).toBe(3);
  });

  test('обмен на клетке: эскроу, подтверждения снимаются при изменении, обмен проходит', async () => {
    const a = await slimeAt(meadow);
    const b = await slimeAt(meadow);
    await items.addToInventory(database, a.id, { typeKey: 'berries', quantity: 5 });
    await items.addToInventory(database, b.id, { typeKey: 'coin_copper', quantity: 12 });
    const t = await trade.open(a.id, b.id);
    await expect(trade.open(b.id, a.id)).rejects.toMatchObject({ code: 'busy' });

    const berries = (await items.listInventory(database, a.id)).find((i) => i.type_key === 'berries');
    await trade.put(a.userId, t.id, berries.id, 3);
    expect(await count(a.id, 'berries')).toBe(2); // 3 ягоды у системы
    // Монеты — из казны рода (GDD §4.4.1), не из сумки.
    expect((await items.listInventory(database, b.id)).find((i) => i.type_key === 'coin_copper')).toBeUndefined();
    await expect(trade.putCoins(b.userId, t.id, 'coin_copper', 13)).rejects.toMatchObject({ code: 'no_coins' });
    await trade.putCoins(b.userId, t.id, 'coin_copper', 12);
    expect(await count(b.id, 'coin_copper')).toBe(0);

    await trade.confirm(a.userId, t.id);
    // b забрал и вернул монеты — подтверждение a снято.
    const v = await trade.view(b.userId, t.id);
    await trade.takeBack(b.userId, t.id, v.mine[0].id);
    expect((await trade.view(a.userId, t.id)).myOk).toBe(false);
    expect(await count(b.id, 'coin_copper')).toBe(12); // вернулись в казну
    await trade.putCoins(b.userId, t.id, 'coin_copper', 10);

    await trade.confirm(a.userId, t.id);
    expect((await trade.confirm(b.userId, t.id)).done).toBe(true);
    expect(await count(a.id, 'coin_copper')).toBe(10);
    expect(await count(b.id, 'berries')).toBe(3);
    expect(await count(b.id, 'coin_copper')).toBe(2);
    const { rows } = await database.query("SELECT type FROM journal_entries WHERE type = 'trade.done'");
    expect(rows).toHaveLength(2);
  });

  test('обмен: на разных клетках нельзя; истёк — вещи вернулись', async () => {
    const a = await slimeAt(meadow);
    const b = await slimeAt({ q: meadow.q + 1, r: meadow.r });
    await expect(trade.open(a.id, b.id)).rejects.toMatchObject({ code: 'not_here' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [b.id, meadow.q, meadow.r]);
    await items.addToInventory(database, a.id, { typeKey: 'wood', quantity: 2 });
    const t = await trade.open(a.id, b.id);
    const wood = (await items.listInventory(database, a.id)).find((i) => i.type_key === 'wood');
    await trade.put(a.userId, t.id, wood.id, Infinity);
    expect(await count(a.id, 'wood')).toBe(0);

    // Пока b думает, a ушёл: сделка не проходит.
    await trade.confirm(a.userId, t.id);
    await database.query('UPDATE slimes SET q = q + 1 WHERE id = $1', [a.id]);
    await expect(trade.confirm(b.userId, t.id)).rejects.toMatchObject({ code: 'not_here' });

    clock.advance(2 * HOUR);
    await scheduler.runOnce();
    expect(await count(a.id, 'wood')).toBe(2);
    expect((await trade.view(a.userId, t.id)).trade.status).toBe('expired');
  });

  test('бот: обмен из 🗺, вдохновение на расстоянии по имени', async () => {
    const a = await slimeAt(meadow);
    const b = await slimeAt(meadow);
    const far = await slimeAt({ q: meadow.q + 3, r: meadow.r });
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const combat = createCombatService({ database, clock, rng: zeroRng });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLifeHandlers(bot, { database, activity, combat, ...screen });
    registerTradeHandlers(bot, { database, trade, ...screen });

    const ctxA = createCtx(a.userId);
    await bot.sendCallback(ctxA, 'm:map');
    expect(buttons(ctxA.out.edits[0].extra)).toContain('t:list');
    await bot.sendCallback(ctxA, 't:list');
    expect(buttons(ctxA.out.edits[1].extra)).toContain(`t:new:${b.id}`);
    await bot.sendCallback(ctxA, `t:new:${b.id}`);
    expect(ctxA.out.replies[0].text).toContain('Обмен');
    const { rows: [t] } = await database.query('SELECT id FROM trades WHERE a_slime_id = $1', [a.id]);
    await bot.sendCallback(ctxA, `t:x:${t.id}`);
    expect(ctxA.out.edits[ctxA.out.edits.length - 1].text).toContain('Обмен отменён');

    // Вдохновение — на расстоянии: имя слайма текстом, только вдохновение.
    await inspirationRepo.addStock(database, a.house_id, 'inspiration_7d', 1);
    await bot.sendCallback(ctxA, 't:remote');
    await bot.sendText(ctxA, far.name);
    const { rows: [r] } = await database.query("SELECT id FROM trades WHERE a_slime_id = $1 AND status = 'open'", [a.id]);
    expect(buttons(ctxA.out.replies[ctxA.out.replies.length - 1].extra)).not.toContain(`t:add:${r.id}`);
    await expect(trade.put(a.userId, r.id, 1, 1)).rejects.toMatchObject({ code: 'remote_only' });
    await bot.sendCallback(ctxA, `t:pi:${r.id}:inspiration_7d`);
    await bot.sendCallback(ctxA, `t:ok:${r.id}`);
    const ctxF = createCtx(far.userId);
    await bot.sendCallback(ctxF, `t:ok:${r.id}`);
    expect(await inspirationRepo.listStock(database, far.house_id)).toEqual([{ type_key: 'inspiration_7d', quantity: 1 }]);
    expect(await inspirationRepo.listStock(database, a.house_id)).toEqual([]);
  });
});
