// Интеграция слоя 7a: земля и стройка (техдизайн слоя 7, §3–§5).
// Нужна DATABASE_URL_TEST (все таблицы в ней очищаются!). Без неё — пропуск.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createScheduler } = require('../../src/worker/scheduler');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerLandHandlers } = require('../../src/handlers/land-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const landService = require('../../src/services/landService');
const land = require('../../src/repositories/land');
const inspirationRepo = require('../../src/repositories/inspiration');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const zeroRng = { next: () => 0 };

describeDb('слой 7a: земля и стройка (PostgreSQL)', () => {
  let clock;
  let activity;
  let scheduler;
  let cells; // две клетки одной ничьей территории (луг/поле, не стартовая зона)
  const prevMode = process.env.INSPIRATION_MODE;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    delete process.env.INSPIRATION_MODE;
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, world_firsts, payments, inspiration_activations,
      trades, site_contributions, buildings, raid_damage, raid_bosses, territory_reserves, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    const { rows } = await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND c.terrain = 'meadow'
        AND t.id = (SELECT c2.territory_id FROM cells c2 JOIN territories t2 ON t2.id = c2.territory_id
                     WHERE NOT t2.is_starter_zone AND c2.terrain = 'meadow' GROUP BY c2.territory_id HAVING count(*) >= 2
                     ORDER BY c2.territory_id LIMIT 1)
      ORDER BY c.q, c.r LIMIT 2`);
    cells = rows;
  });

  afterAll(async () => {
    if (prevMode !== undefined) process.env.INSPIRATION_MODE = prevMode;
    await database.close();
  });

  beforeEach(async () => {
    clock = createFakeClock(NEUTRAL_TIME);
    activity = createActivityService({ database, clock, rngFor: () => zeroRng });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent }
    });
    await database.query('DELETE FROM outbox');
  });

  let nextUser = 8000;
  async function slimeAt(cell, { builder = 0 } = {}) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cell.q, cell.r]);
    if (builder) {
      await database.query("INSERT INTO slime_skills (slime_id, skill, practice) VALUES ($1, 'construction', $2)", [slime.id, builder]);
    }
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  const give = (s, typeKey, quantity) => items.addToInventory(database, s.id, { typeKey, quantity });
  const keys = async () => (await database.query("SELECT payload->>'key' AS k FROM outbox ORDER BY id")).rows.map((r) => r.k);

  async function buildToEnd(slime, siteId) {
    for (let i = 0; i < 40; i++) {
      const b = await land.getBuilding(database, siteId);
      if (b.status !== 'site') return b;
      await activity.startBuild(slime.id, siteId);
      clock.advance(HOUR);
      await scheduler.runOnce();
    }
    return land.getBuilding(database, siteId);
  }

  test('гонка за ничью землю: первый достроивший владеет, второму снесённое вернулось', async () => {
    const a = await slimeAt(cells[0], { builder: 1000 });
    const b = await slimeAt(cells[1]);
    const siteA = await database.transaction((db) => landService.startSite(db, a, 'manor'));
    const siteB = await database.transaction((db) => landService.startSite(db, b, 'manor'));
    await expect(database.transaction((db) => landService.startSite(db, a, 'manor'))).rejects.toMatchObject({ code: 'already_site' });
    // На экране земли (свободная клетка той же территории): своему роду кнопки второй усадьбы нет,
    // другому роду — есть.
    {
      const { rows: [free] } = await database.query(`SELECT q, r FROM cells WHERE territory_id = $1
        AND terrain NOT IN ('river', 'sea', 'lake', 'mountain') AND NOT (q = $2 AND r = $3) AND NOT (q = $4 AND r = $5) LIMIT 1`,
      [cells[0].territory_id, cells[0].q, cells[0].r, cells[1].q, cells[1].r]);
      const bot = createFakeBot();
      const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
      registerLandHandlers(bot, { database, activity, ...screen });
      const c = await slimeAt(free);
      await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [a.id, free.q, free.r]);
      const own = createCtx(a.userId);
      await bot.sendCallback(own, 'l:open');
      expect(buttons(own.out.edits[0].extra)).not.toContain('l:new:manor');
      // В списке — только постройки клетки слайма (GDD §8.3): здесь пусто, две стройки — на других клетках.
      expect(own.out.edits[0].text).toContain('На этой клетке построек нет.');
      expect(own.out.edits[0].text).toContain('Ещё на территории: 2 — все свои во 🟢 → 🏘 Владения.');
      expect(buttons(own.out.edits[0].extra)).not.toContain(`l:s:${siteA.id}`);
      const other = createCtx(c.userId);
      await bot.sendCallback(other, 'l:open');
      expect(buttons(other.out.edits[0].extra)).toContain('l:new:manor');
      await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [a.id, cells[0].q, cells[0].r]);
      // На клетке своей стройки — она в списке с кнопкой, чужая с соседней клетки — только числом.
      const home = createCtx(a.userId);
      await bot.sendCallback(home, 'l:open');
      expect(buttons(home.out.edits[0].extra)).toContain(`l:s:${siteA.id}`);
      expect(buttons(home.out.edits[0].extra)).not.toContain(`l:s:${siteB.id}`);
      expect(home.out.edits[0].text).toContain('Ещё на территории: 1');
      expect(home.out.edits[0].text).not.toContain('построек нет');
    }

    await give(b, 'wood', 7);
    expect(await database.transaction((db) => landService.deliver(db, b, siteB.id))).toEqual({ wood: 7 });
    await expect(database.transaction((db) => landService.deliver(db, b, siteB.id))).rejects.toMatchObject({ code: 'nothing_needed' });

    await give(a, 'wood', 70);
    await give(a, 'stone', 60);
    await give(a, 'clay', 30);
    expect(await database.transaction((db) => landService.deliver(db, a, siteA.id))).toEqual({ wood: 60, stone: 60, clay: 30 });
    expect((await items.countByType(database, a.id)).wood).toBe(10); // лишнее осталось в сумке
    const done = await buildToEnd(a, siteA.id);
    expect(done.status).toBe('active');

    const t = await land.getTerritory(database, cells[0].territory_id);
    expect(t.owner_house_id).toBe(a.house_id);
    expect((await land.getBuilding(database, siteB.id)).status).toBe('cancelled');
    expect((await items.countByType(database, b.id)).wood).toBe(7);
    expect(await keys()).toEqual(expect.arrayContaining(['build.done', 'build.lost_race']));
    await expect(database.transaction((db) => landService.startSite(db, b, 'manor'))).rejects.toMatchObject({ code: 'owned' });

    // Экран доступа у владельца: режим и металл пошлины.
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    registerLandHandlers(bot, { database, activity, ...screen });
    const ctx = createCtx(a.userId);
    await bot.sendCallback(ctx, 'l:open');
    expect(ctx.out.edits[0].text).toContain('доступ: открыто');
    await bot.sendCallback(ctx, 'l:acc');
    await bot.sendCallback(ctx, 'l:am:toll');
    await bot.sendCallback(ctx, 'l:tc');
    expect(await land.getTerritory(database, t.id)).toMatchObject({ access: 'toll', toll_coin: 'coin_copper', toll_amount: 1 });
    await land.setAccess(database, t.id, { access: 'open' });
    const other = createCtx(b.userId);
    await bot.sendCallback(other, 'l:am:closed');
    expect(other.out.answers.pop()).toMatchObject({ show_alert: true });
  });

  test('доступ чужих: закрыто — нельзя; пошлина — монеты владельцу за каждую добычу', async () => {
    const t = await land.getTerritory(database, cells[0].territory_id);
    const stranger = await slimeAt(cells[0]);
    await land.setAccess(database, t.id, { access: 'closed' });
    await expect(activity.startGather(stranger.id, 'berries')).rejects.toMatchObject({ code: 'land_closed' });

    await land.setAccess(database, t.id, { access: 'toll', tollCoin: 'coin_copper', tollAmount: 2 });
    await expect(activity.startGather(stranger.id, 'berries')).rejects.toMatchObject({ code: 'toll_unpaid' });
    await give(stranger, 'coin_copper', 3);
    await activity.startGather(stranger.id, 'berries');
    expect((await items.spendable(database, stranger.id)).coin_copper).toBe(1); // пошлина — из казны рода добытчика (GDD §4.4.1)
    const stock = await inspirationRepo.listStock(database, t.owner_house_id);
    expect(stock).toEqual([{ type_key: 'coin_copper', quantity: 2 }]);
    // Владелец видит пошлины на экране земли.
    const owner = (await database.query('SELECT user_id FROM houses WHERE id = $1', [t.owner_house_id])).rows[0].user_id;
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    registerLandHandlers(bot, { database, activity, ...screen });
    const ctx = createCtx(Number(owner));
    await bot.sendCallback(ctx, 'l:open');
    expect(ctx.out.edits[0].text).toContain('Пошлины в казне рода: 🪙 Медная монета ×2');
    await land.setAccess(database, t.id, { access: 'open' });
  });

  test('без вдохновения 3 дня — земля ничья, постройки заброшены', async () => {
    const t = await land.getTerritory(database, cells[0].territory_id);
    await database.query('UPDATE slimes SET inspired_until = $2 WHERE house_id = $1', [t.owner_house_id, new Date(clock.now().getTime() - 2 * DAY)]);
    expect(await database.transaction((db) => landService.checkLand(db, clock.now()))).toBe(0);
    await database.query('UPDATE slimes SET inspired_until = $2 WHERE house_id = $1', [t.owner_house_id, new Date(clock.now().getTime() - 4 * DAY)]);
    expect(await database.transaction((db) => landService.checkLand(db, clock.now()))).toBe(1);
    expect((await land.getTerritory(database, t.id)).owner_house_id).toBeNull();
    const [manor] = await land.listBuildings(database, t.id);
    expect(manor.status).toBe('abandoned');
    expect(await keys()).toContain('land.lost');
  });

  test('🏰 Земля в стартовой зоне: усадьба — только за зоной, ближайший выход и «🌾 Идти туда» (GDD §15.5); вне зоны строки нет', async () => {
    const spawn = await world.getSpawnCell(database);
    const s = await slimeAt(spawn);
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLandHandlers(bot, { database, activity, ...screen });
    const ctx = createCtx(s.userId);
    await bot.sendCallback(ctx, 'l:open');
    const scr = ctx.out.edits.at(-1);
    expect(scr.text).toMatch(/Усадьба и другие постройки — только за стартовой зоной \(здесь — шалаш\)\. Ближайший выход: [а-яё -]+, шагов: \d+ — клетка -?\d+, -?\d+\./);
    expect(buttons(scr.extra)).toContain('s:goto:exit');
    expect(buttons(scr.extra)).not.toContain('l:new:manor');

    const out = await slimeAt(cells[0]);
    const ctx2 = createCtx(out.userId);
    await bot.sendCallback(ctx2, 'l:open');
    expect(ctx2.out.edits.at(-1).text).not.toContain('Ближайший выход');
    expect(buttons(ctx2.out.edits.at(-1).extra)).not.toContain('s:goto:exit');
  });

  test('экраны: 🔨 Дела → 🏰 Земля, заложить усадьбу, отнести, строить', async () => {
    // Свободная клетка той же (снова ничьей) территории: клетка второй стройки освободилась.
    const s = await slimeAt(cells[1], { builder: 1000 });
    await give(s, 'wood', 10);
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLandHandlers(bot, { database, activity, ...screen });
    const ctx = createCtx(s.userId);

    await bot.sendCallback(ctx, 'm:map');
    expect(ctx.out.edits[0].text).toContain('Ничья земля');
    expect(buttons(ctx.out.edits[0].extra)).not.toContain('l:open'); // Земля — в Делах, не на карте
    await bot.sendCallback(ctx, 'm:work');
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain('l:open');
    await bot.sendCallback(ctx, 'l:open');
    const landScreen = ctx.out.edits.at(-1);
    // Заброшенная усадьба — на соседней клетке: в списке её нет, только числом (GDD §8.3).
    expect(landScreen.text).not.toContain('заброшена');
    expect(landScreen.text).toContain('Ещё на территории: 1');
    expect(buttons(landScreen.extra)).toContain('l:new:manor');
    expect(buttons(landScreen.extra)).toContain('m:work'); // «Назад» — в Дела
    await bot.sendCallback(ctx, 'l:new:manor');
    const site = ctx.out.edits.at(-1);
    expect(site.text).toContain('Усадьба');
    const siteId = buttons(site.extra).find((d) => d.startsWith('l:dl:')).split(':')[2];
    // Материалов на площадке нет — строить нечего, кнопки стройки в Делах нет.
    await bot.sendCallback(ctx, 'm:work');
    expect(buttons(ctx.out.edits.at(-1).extra)).not.toContain(`l:b:${siteId}`);
    await bot.sendCallback(ctx, `l:dl:${siteId}`);
    const deliver = ctx.out.edits.at(-1);
    expect(deliver.text).toContain('Сдать материалы');
    expect(deliver.text).toContain('👤 Чья: твой род');
    expect(buttons(deliver.extra)).toEqual(expect.arrayContaining([`l:dla:${siteId}`, `l:dlq:${siteId}:wood`, `l:dln:${siteId}:wood`]));
    // Сколько — числом: 3 древесины, потом всё нужное.
    await bot.sendCallback(ctx, `l:dln:${siteId}:wood`);
    expect(ctx.out.replies.at(-1).text).toContain('Сколько сдать');
    await bot.sendText(ctx, 'abc');
    expect(ctx.out.replies.at(-1).text).toContain('целое число');
    await bot.sendText(ctx, '3');
    expect(ctx.out.replies.at(-1).text).toMatch(/^Снесено: .*Древесина ×3$/); // своя стройка — прежний ответ
    await bot.sendCallback(ctx, `l:dla:${siteId}`);
    expect(ctx.out.answers.pop()).toMatch(/^Снесено: .*Древесина ×7$/);
    // Материалы сданы — «🔨 Строить» прямо в Делах.
    await bot.sendCallback(ctx, 'm:work');
    const work = ctx.out.edits.at(-1);
    expect(buttons(work.extra)).toContain(`l:b:${siteId}`);
    expect(work.extra.reply_markup.inline_keyboard.flat().map((b) => b.text)).toContain('🔨 Строить: Усадьба — 0% · твой род');
    await bot.sendCallback(ctx, `l:b:${siteId}`);
    expect((await players.getSlime(database, s.id)).activity.type).toBe('build');
    // Занят стройкой — кнопки стройки нет, а «🏰 Земля» осталась.
    await bot.sendCallback(ctx, 'm:work');
    expect(buttons(ctx.out.edits.at(-1).extra)).not.toContain(`l:b:${siteId}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain('l:open');
  });
});
