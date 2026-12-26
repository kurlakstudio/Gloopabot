// Интеграция слоя 7c: рынок (лоты со сроком, сбор, комиссия, выручка), «Странствие» и груз,
// АФК-логистика (караван), сон в убежище в АФК (техдизайн слоя 7, §7). Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createCombatService } = require('../../src/services/combatService');
const { createAfkService } = require('../../src/services/afkService');
const { createScheduler } = require('../../src/worker/scheduler');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerMarketHandlers } = require('../../src/handlers/market-handlers');
const { registerAfkHandlers } = require('../../src/handlers/afk-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const marketService = require('../../src/services/marketService');
const houseService = require('../../src/services/houseService');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const treasury = require('../../src/repositories/treasury');
const world = require('../../src/repositories/world');
const hex = require('../../src/sim/hex');
const { BUILDINGS } = require('../../src/constants/buildings');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const zeroRng = { next: () => 0 };

describeDb('слой 7c: рынки и караваны (PostgreSQL)', () => {
  let clock;
  let activity;
  let movement;
  let afk;
  let scheduler;
  let cells;
  let owner; // род-владелец рынка и склада
  let market;
  let storage;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.INSPIRATION_MODE = 'test';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, world_firsts, payments, inspiration_activations,
      trades, market_accounts, market_lots, shelters, site_contributions, buildings, raid_damage, raid_bosses, territory_reserves,
      slimes, houses, scheduled_events, cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    const { rows } = await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c WHERE c.territory_id =
      (SELECT c2.territory_id FROM cells c2 JOIN territories t ON t.id = c2.territory_id
        WHERE NOT t.is_starter_zone AND c2.terrain IN ('field', 'meadow')
        GROUP BY c2.territory_id HAVING count(*) >= 4 ORDER BY c2.territory_id LIMIT 1)
      AND c.terrain IN ('field', 'meadow') ORDER BY c.q, c.r`);
    cells = rows;
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  beforeEach(async () => {
    clock = createFakeClock(NEUTRAL_TIME);
    activity = createActivityService({ database, clock, rngFor: () => zeroRng });
    movement = createMovementService({ database, clock });
    const combat = createCombatService({ database, clock, rng: zeroRng });
    afk = createAfkService({ database, clock, movement, activity, combat });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: {
        ...BACKGROUND_NOOP,
        [activity.ACTIVITY_EVENT]: activity.handleActivityEvent,
        [movement.STEP_EVENT]: movement.handleStepEvent,
        [afk.THINK_EVENT]: afk.handleThinkEvent
      }
    });
    await database.query('DELETE FROM outbox');
  });

  let nextUser = 9500;
  async function slimeAt(cell) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cell.q, cell.r]);
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  const reload = async (s) => ({ ...(await players.getSlime(database, s.id)), userId: s.userId });
  const give = (s, typeKey, quantity) => items.addToInventory(database, s.id, { typeKey, quantity });
  // Сколько у слайма: вещи в сумке, монеты — в казне его рода (GDD §4.4.1).
  const count = async (s, typeKey) => (await items.spendable(database, s.id))[typeKey] || 0;
  const stack = async (s, typeKey) => (await items.listInventory(database, s.id)).find((i) => i.type_key === typeKey);
  async function built(kind, cell, houseId) {
    const b = await land.createBuilding(database, { territoryId: cell.territory_id, q: cell.q, r: cell.r, kind, houseId });
    await land.setStatus(database, b.id, 'active', { completedAt: clock.now(), durability: BUILDINGS[kind].durability });
    return land.getBuilding(database, b.id);
  }
  const tx = (fn) => database.transaction(fn);
  async function run(minutes, step = 5) {
    for (let t = 0; t < minutes; t += step) {
      clock.advance(step * MIN);
      while (await scheduler.runOnce()) { /* созревшие события */ }
    }
  }

  test('лот: сбор 2 % сгорает, покупка — монеты продавцу сразу в казну за вычетом комиссии (GDD §4.4.1)', async () => {
    owner = await slimeAt(cells[0]);
    await land.setOwner(database, cells[0].territory_id, owner.house_id, clock.now());
    storage = await built('storage', cells[0], owner.house_id);
    market = await built('market', cells[1], owner.house_id);

    const seller = await slimeAt(cells[1]);
    await give(seller, 'wild_grain', 20);
    await expect(tx((db) => marketService.listLot(db, seller, { itemId: 0, quantity: 1, coin: 'coin_copper', price: 5, now: clock.now() })))
      .rejects.toMatchObject({ code: 'no_item' });
    const grain = await stack(seller, 'wild_grain');
    await expect(tx((db) => marketService.listLot(db, seller, { itemId: grain.id, quantity: 10, coin: 'coin_copper', price: 5, now: clock.now() })))
      .rejects.toMatchObject({ code: 'no_coins', details: { amount: 1 } });
    await give(seller, 'coin_copper', 3);
    const { fee } = await tx((db) => marketService.listLot(db, seller, { itemId: grain.id, quantity: 10, coin: 'coin_copper', price: 5, now: clock.now() }));
    expect(fee).toBe(1); // 2 % от 50 = 1
    expect(await count(seller, 'coin_copper')).toBe(2);
    expect(await count(seller, 'wild_grain')).toBe(10);

    const buyer = await slimeAt(cells[1]);
    await give(buyer, 'coin_copper', 30);
    const [lot] = await marketService.openLots(database, market.id, clock.now());
    await expect(tx((db) => marketService.buy(db, seller, lot.id, 1, clock.now()))).rejects.toMatchObject({ code: 'own_lot' });
    const res = await tx((db) => marketService.buy(db, buyer, lot.id, 4, clock.now()));
    expect(res).toEqual({ quantity: 4, total: 20, fee: 1 }); // комиссия 5 %
    expect(await count(buyer, 'wild_grain')).toBe(4);
    expect(await count(buyer, 'coin_copper')).toBe(10);
    // Выручка — сразу в казну продавца, счёта на рынке нет; комиссия — в казну владельца рынка.
    expect(await marketService.account(database, market.id, seller.house_id)).toEqual([]);
    expect(await count(seller, 'coin_copper')).toBe(2 + 19);
    const store = await houseService.listStorage(database, storage.id);
    expect(store.find((i) => i.type_key === 'coin_copper')).toBeUndefined();
    expect(await treasury.count(database, owner.house_id, 'coin_copper')).toBe(1);
    expect((await items.getSkill(database, buyer.id, 'trading')).manual_successes).toBe(1);
    expect((await items.getSkill(database, seller.id, 'trading')).manual_successes).toBe(1);

    await expect(tx((db) => marketService.collect(db, seller))).rejects.toMatchObject({ code: 'empty' });
    // Старый счёт (до казны) — «Забрать выручку» кладёт его в казну, место в сумке не нужно.
    await database.query('INSERT INTO market_accounts (market_id, house_id, coin, amount) VALUES ($1, $2, $3, 4)', [market.id, seller.house_id, 'coin_copper']);
    await tx((db) => marketService.collect(db, seller));
    expect(await count(seller, 'coin_copper')).toBe(25);
    // Монеты — не товар: лот «монеты» не выставить.
    await database.query("INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ('coin_copper', 3, 3, 'slime', $1)", [seller.id]);
    const coinStack = (await items.listInventory(database, seller.id)).find((i) => i.type_key === 'coin_copper');
    await expect(tx((db) => marketService.listLot(db, seller, { itemId: coinStack.id, quantity: 1, coin: 'coin_copper', price: 1, now: clock.now() })))
      .rejects.toMatchObject({ code: 'no_item' });
    await database.query('DELETE FROM items WHERE id = $1', [coinStack.id]);
  });

  test('срок лота: после 3 дней не купить, продавец забирает товар; лимит 10 лотов', async () => {
    const seller = await slimeAt(cells[1]);
    await give(seller, 'coin_copper', 50);
    await give(seller, 'berries', 30);
    const berries = await stack(seller, 'berries');
    for (let i = 0; i < 10; i++) {
      await tx((db) => marketService.listLot(db, seller, { itemId: berries.id, quantity: 1, coin: 'coin_copper', price: 1, now: clock.now() }));
    }
    await expect(tx((db) => marketService.listLot(db, seller, { itemId: berries.id, quantity: 1, coin: 'coin_copper', price: 1, now: clock.now() })))
      .rejects.toMatchObject({ code: 'limit' });
    const [lot] = await marketService.houseLots(database, market.id, seller.house_id);
    const buyer = await slimeAt(cells[1]);
    await give(buyer, 'coin_copper', 5);
    clock.advance(3 * DAY + MIN);
    await expect(tx((db) => marketService.buy(db, buyer, lot.id, 1, clock.now()))).rejects.toMatchObject({ code: 'expired' });
    expect(await marketService.openLots(database, market.id, clock.now())).toHaveLength(0);
    await tx((db) => marketService.takeBack(db, seller, lot.id, clock.now()));
    expect(await count(seller, 'berries')).toBe(21);
  });

  test('«Странствие»: шаги растят навык, грузоподъёмность +1 кг за 20 практики', async () => {
    const s = await slimeAt(cells[0]);
    expect((await items.inventoryLimits(database, s.id)).baseWeightKg).toBe(30);
    await movement.startMove(s.id, cells[1]);
    await run(60);
    expect((await items.getSkill(database, s.id, 'travel')).practice).toBeGreaterThan(0);
    await items.saveSkill(database, s.id, 'travel', { practice: 205, manual_successes: 0, mastered_at: null }, clock.now());
    expect((await items.inventoryLimits(database, s.id)).baseWeightKg).toBe(40);
    await items.saveSkill(database, s.id, 'travel', { practice: 1000, manual_successes: 0, mastered_at: null }, clock.now());
    expect((await items.inventoryLimits(database, s.id)).baseWeightKg).toBe(60);
  });

  test('караван в АФК: со склада → на рынок → выставить → забрать выручку → на склад', async () => {
    const s = await slimeAt(cells[0]);
    await database.query('UPDATE slimes SET house_id = $2, ordinal = (SELECT max(ordinal) + 1 FROM slimes WHERE house_id = $2) WHERE id = $1', [s.id, owner.house_id]); // слайм рода-владельца
    const caravan = await reload(s);
    await items.saveSkill(database, caravan.id, 'trading', { practice: 5, manual_successes: 5, mastered_at: clock.now() }, clock.now());
    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('flax', 15, 'storage', $1)", [storage.id]);
    await treasury.add(database, owner.house_id, 'coin_copper', 10); // сбор за лот — из казны рода (GDD §4.4.1)
    const id = await afk.addPreset(caravan.id, 'forage_eat', 'Караван');
    const b = await players.getSlime(database, caravan.id);
    b.behavior.scenarios[0] = {
      ...b.behavior.scenarios[0], enabled: true, refine: { repeat: false, start_if: [], stop_if: [] },
      steps: [
        { type: 'fetch', resource: 'flax', n: 10 },
        { type: 'go', target: { kind: 'building', id: Number(market.id) } },
        { type: 'sell', resource: 'flax', n: 10, coin: 'coin_copper', price: 2 },
        { type: 'collect' },
        { type: 'go', target: { kind: 'storage' } },
        { type: 'store', resource: 'all' }
      ]
    };
    await players.setBehavior(database, caravan.id, b.behavior);
    await afk.setAfk(caravan.id, true);
    await run(240); // шаг по полю — 10 минут, туда и обратно с делами — около 3 часов
    // Сценарий-караван повторяется: первый проход отвёз 10 льна, второй — оставшиеся 5.
    const flax = (await marketService.houseLots(database, market.id, owner.house_id)).filter((l) => l.type_key === 'flax');
    expect(flax.map((l) => l.quantity).sort()).toEqual([10, 5].sort());
    expect(flax.every((l) => l.afk && l.price === 2)).toBe(true);
    const store = await houseService.listStorage(database, storage.id);
    expect(store.find((i) => i.type_key === 'flax')).toBeUndefined();
    const route = (await database.query("SELECT params FROM journal_entries WHERE slime_id = $1 AND type = 'move.arrived' ORDER BY id", [caravan.id]))
      .rows.map((r) => `${r.params.q},${r.params.r}`);
    expect(route.slice(0, 2)).toEqual([`${cells[1].q},${cells[1].r}`, `${cells[0].q},${cells[0].r}`]); // к рынку и обратно к складу
    expect(id).toBeTruthy();
    await afk.setAfk(caravan.id, false);
  });

  test('условие «на складе есть X»: караван не ходит порожняком (долг слоя 7c)', async () => {
    const s = await slimeAt(cells[0]);
    await database.query('UPDATE slimes SET house_id = $2, ordinal = (SELECT max(ordinal) + 1 FROM slimes WHERE house_id = $2) WHERE id = $1', [s.id, owner.house_id]);
    const caravan = await reload(s);
    await items.saveSkill(database, caravan.id, 'trading', { practice: 5, manual_successes: 5, mastered_at: clock.now() }, clock.now());
    const id = await afk.addPreset(caravan.id, 'forage_eat', 'Караван льна');
    const b = await players.getSlime(database, caravan.id);
    b.behavior.scenarios[0] = {
      ...b.behavior.scenarios[0], enabled: true, refine: { repeat: false, start_if: [], stop_if: [] },
      steps: [{ type: 'fetch', resource: 'flax', n: 10 }, { type: 'go', target: { kind: 'building', id: Number(market.id) } }]
    };
    await players.setBehavior(database, caravan.id, b.behavior);
    await afk.setStockCondition(caravan.id, id, { item: 'flax', op: '>=', n: 10 });
    await database.query("DELETE FROM items WHERE container_type = 'storage' AND type_key = 'flax'");
    await afk.setAfk(caravan.id, true);
    await run(60, 5);
    expect((await reload(caravan)).afk_state?.scenario_id).toBeFalsy(); // льна нет — сценарий не начат, к рынку не идёт
    expect(await count(caravan, 'flax')).toBe(0);

    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('flax', 10, 'storage', $1)", [storage.id]);
    // Гулял по характеру (GDD §3.5.7) — вернулся и взял лён.
    for (let i = 0; i < 24 && !(await count(caravan, 'flax')); i++) await run(5, 5);
    const moved = await reload(caravan);
    expect(await count(moved, 'flax')).toBe(10);
    expect(moved.activity?.type === 'move' || (moved.q === cells[1].q && moved.r === cells[1].r)).toBe(true);
    await afk.setAfk(caravan.id, false);
    await database.query("UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1", [caravan.id]);
  });

  test('АФК: устал — идёт спать в убежище, если оно недалеко, и получает отдых', async () => {
    const home = await built('house_home', cells[2], owner.house_id);
    const s = await slimeAt(cells[3]);
    await database.query('UPDATE slimes SET house_id = $2, ordinal = (SELECT max(ordinal) + 1 FROM slimes WHERE house_id = $2) WHERE id = $1', [s.id, owner.house_id]);
    await database.query('INSERT INTO shelters (slime_id, building_id) VALUES ($1, $2)', [s.id, home.id]);
    expect(hex.distance(cells[2], cells[3])).toBeLessThanOrEqual(6);
    await items.saveSkill(database, s.id, 'foraging', { practice: 5, manual_successes: 5, mastered_at: clock.now() }, clock.now());
    const id = await afk.addPreset(s.id, 'forage_eat', 'Сбор');
    await afk.toggleScenario(s.id, id);
    await database.query('UPDATE slimes SET fatigue = 90 WHERE id = $1', [s.id]);
    await afk.setAfk(s.id, true);
    await run(10 * 60, 10);
    const after = await players.getSlime(database, s.id);
    expect(after.rested_until).not.toBeNull();
    await afk.setAfk(s.id, false);
  });

  test('экраны: рынок в 🗺, выставить лот мастером, мои лоты; мастер шагов АФК', async () => {
    const s = await slimeAt(cells[1]);
    await give(s, 'reed', 6);
    await give(s, 'coin_copper', 5);
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerMarketHandlers(bot, { database, ...screen });
    registerAfkHandlers(bot, { database, afk, ...screen });
    const ctx = createCtx(s.userId);

    await bot.sendCallback(ctx, 'm:map');
    expect(buttons(ctx.out.edits[0].extra)).toContain('mk:o');
    await bot.sendCallback(ctx, 'mk:o');
    expect(ctx.out.edits[1].text).toContain('Рынок');
    await bot.sendCallback(ctx, 'mk:s');
    const reed = await stack(s, 'reed');
    await bot.sendCallback(ctx, `mk:si:${reed.id}`);
    await bot.sendCallback(ctx, `mk:sq:${reed.id}:5`);
    await bot.sendCallback(ctx, `mk:sc:${reed.id}:5:0`);
    expect(buttons(ctx.out.edits[ctx.out.edits.length - 1].extra)).toContain(`mk:sp:${reed.id}:5:0:10`);
    await bot.sendCallback(ctx, `mk:sp:${reed.id}:5:0:10`);
    expect(ctx.out.edits[ctx.out.edits.length - 1].text).toContain('🎋 Тростник 🔵 ×5'); // эмодзи предмета и кружок качества
    expect(await count(s, 'coin_copper')).toBe(4); // сбор: 2 % от 50 = 1

    // Мастер шагов: склад, рынок, стройка; цель «Убежище».
    const id = await afk.addPreset(s.id, 'forage_eat', 'Логистика');
    await bot.sendCallback(ctx, `k:as:${id}`);
    const types = buttons(ctx.out.edits[ctx.out.edits.length - 1].extra);
    expect(types).toEqual(expect.arrayContaining([`k:at:${id}:storage`, `k:at:${id}:market`, `k:at:${id}:site`]));
    await bot.sendCallback(ctx, `k:at:${id}:storage`);
    await bot.sendCallback(ctx, `k:lst:${id}:all`);
    await bot.sendCallback(ctx, `k:at:${id}:go`);
    await bot.sendCallback(ctx, `k:ag:${id}:shelter`);
    const sc = ctx.out.edits[ctx.out.edits.length - 1].text;
    expect(sc).toContain('На склад: всё, кроме еды');
    expect(sc).toContain('Идти: 🛏 Убежище');

    // Условие склада: выбрать вещь (из сумки или складов) и порог.
    await bot.sendCallback(ctx, `k:stk:${id}`);
    expect(buttons(ctx.out.edits[ctx.out.edits.length - 1].extra)).toContain(`k:stki:${id}:reed`);
    await bot.sendCallback(ctx, `k:stki:${id}:reed`);
    expect(buttons(ctx.out.edits[ctx.out.edits.length - 1].extra)).toContain(`k:stkn:${id}:reed:ge:5`);
    await bot.sendCallback(ctx, `k:stkn:${id}:reed:ge:5`);
    expect(ctx.out.edits[ctx.out.edits.length - 1].text).toContain('Запускать, если на складе 🎋 Тростник ≥ 5');
    await bot.sendCallback(ctx, `k:stkx:${id}`);
    expect(ctx.out.edits[ctx.out.edits.length - 1].text).toContain('Склад: без условия');
  });
});
