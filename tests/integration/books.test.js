// Интеграция слоя 8a: книги и теория (техдизайн слоя 8, §2). Нужна DATABASE_URL_TEST.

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
const { registerBookHandlers } = require('../../src/handlers/book-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const bookService = require('../../src/services/bookService');
const houseService = require('../../src/services/houseService');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { MILESTONES } = require('../../src/constants/skills');
const { BUILDINGS } = require('../../src/constants/buildings');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const HOUR = 60 * 60 * 1000;
const zeroRng = { next: () => 0 };

describeDb('слой 8a: книги и теория (PostgreSQL)', () => {
  let clock;
  let activity;
  let scheduler;
  let cell;
  let author;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, slime_perks, outbox, journal_entries, world_firsts, payments,
      inspiration_activations, trades, market_accounts, market_lots, shelters, site_contributions, buildings, raid_damage,
      raid_bosses, territory_reserves, slimes, houses, scheduled_events, cells, territories, districts, regions, biomes
      RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    cell = (await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND c.terrain = 'field' ORDER BY c.q, c.r LIMIT 1`)).rows[0];
  });

  afterAll(async () => {
    await database.close();
  });

  beforeEach(async () => {
    clock = createFakeClock(NEUTRAL_TIME);
    activity = createActivityService({ database, clock, rngFor: () => zeroRng });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent }
    });
  });

  let nextUser = 9700;
  async function slimeAt(c) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, c.q, c.r]);
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  const give = (s, typeKey, quantity) => items.addToInventory(database, s.id, { typeKey, quantity });
  const practiceOf = async (s, skill, practice) => items.saveSkill(database, s.id, skill, { practice, manual_successes: 0, mastered_at: null }, clock.now());
  const finish = async () => { clock.advance(10 * HOUR); await scheduler.runOnce(); };

  test('папирус: 4 тростника → 1 папирус без мастерской; полотно для книги не годится', async () => {
    const s = await slimeAt(cell);
    await give(s, 'reed', 4);
    await activity.startCraft(s.id, 'papyrus');
    await finish();
    const bag = await items.countByType(database, s.id);
    expect(bag.papyrus).toBe(1);
    expect(bag.reed || 0).toBe(0);
    await practiceOf(s, 'foraging', MILESTONES[1]);
    await database.transaction((db) => bookService.takeLiteracy(db, s.id));
    await give(s, 'linen_cloth', 3);
    await expect(activity.startWrite(s.id, 'foraging', 0)).rejects.toMatchObject({ code: 'no_inputs' });
  });

  test('«Грамотность»: закрыта до первой вехи, потом берётся; без неё писать нельзя', async () => {
    author = await slimeAt(cell);
    expect(await bookService.literacyReady(database, author.id)).toBe(false);
    await practiceOf(author, 'foraging', MILESTONES[1]);
    await give(author, 'papyrus', 10);
    await expect(activity.startWrite(author.id, 'foraging', 0)).rejects.toMatchObject({ code: 'need_literacy' });
    expect(await database.transaction((db) => bookService.takeLiteracy(db, author.id))).toBe(true);
  });

  test('написать: только вехи, до которых дошёл сам; 3 папируса; на книге — автор', async () => {
    await expect(activity.startWrite(author.id, 'foraging', 2)).rejects.toMatchObject({ code: 'book_too_high' });
    await activity.startWrite(author.id, 'foraging', 0);
    expect((await items.countByType(database, author.id)).papyrus).toBe(7);
    await finish();
    const [book] = await bookService.booksOf(database, author.id);
    expect(book.attrs).toEqual({ skill: 'foraging', milestone: 0, author: author.name, copyist: null });
    expect((await items.getSkill(database, author.id, 'scholarship')).practice).toBeGreaterThan(0);
  });

  test('переписать: оригинал остаётся, копия — с переписчиком, дешевле (1 папирус)', async () => {
    const scribe = await slimeAt(cell);
    await practiceOf(scribe, 'mining', MILESTONES[0]);
    await database.transaction((db) => bookService.takeLiteracy(db, scribe.id));
    await give(scribe, 'papyrus', 1);
    // Книга — от автора через обмен: атрибуты не теряются и книги не слипаются в стопку.
    const trade = createTradeService({ database, clock });
    const t = await trade.open(author.id, scribe.id);
    const [original] = await bookService.booksOf(database, author.id);
    await trade.put(author.userId, t.id, original.id, 1);
    await trade.confirm(author.userId, t.id);
    await trade.confirm(scribe.userId, t.id);
    const [got] = await bookService.booksOf(database, scribe.id);
    await activity.startCopy(scribe.id, got.id);
    await finish();
    const books = await bookService.booksOf(database, scribe.id);
    expect(books).toHaveLength(2);
    expect(books.map((b) => b.attrs.copyist).sort()).toEqual([null, scribe.name].sort());
    expect(books.every((b) => b.attrs.author === author.name)).toBe(true);
    expect((await items.countByType(database, scribe.id)).papyrus || 0).toBe(0);
  });

  test('прочесть: только в убежище, по порядку вех; книга исчезает, теория растёт', async () => {
    const reader = await slimeAt(cell);
    await land.setOwner(database, cell.territory_id, reader.house_id, clock.now());
    const home = await land.createBuilding(database, { territoryId: cell.territory_id, q: cell.q, r: cell.r, kind: 'house_home', houseId: reader.house_id });
    await land.setStatus(database, home.id, 'active', { durability: BUILDINGS.house_home.durability });
    const bookId = await bookService.addBook(database, reader.id, { skill: 'foraging', milestone: 0, author: 'X', copyist: null });
    const second = await bookService.addBook(database, reader.id, { skill: 'foraging', milestone: 1, author: 'X', copyist: null });
    await expect(activity.startRead(reader.id, bookId)).rejects.toMatchObject({ code: 'read_in_shelter' });
    await database.transaction((db) => houseService.settleHome(db, reader, home.id, clock.now()));
    await expect(activity.startRead(reader.id, second)).rejects.toMatchObject({ code: 'wrong_book' });

    // Отмена чтения возвращает книгу.
    await activity.startRead(reader.id, bookId);
    expect(await bookService.booksOf(database, reader.id)).toHaveLength(1);
    await activity.stop(reader.id);
    expect(await bookService.booksOf(database, reader.id)).toHaveLength(2);

    const again = (await bookService.booksOf(database, reader.id)).find((b) => b.attrs.milestone === 0);
    await activity.startRead(reader.id, again.id);
    await finish();
    expect((await items.getSkill(database, reader.id, 'foraging')).theory).toBe(1);
    expect((await bookService.booksOf(database, reader.id)).map((b) => b.attrs.milestone)).toEqual([1]);
  });

  test('экран 📚: перк, книги, написать', async () => {
    const s = await slimeAt(cell);
    await practiceOf(s, 'cooking', MILESTONES[0]);
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    registerBookHandlers(bot, { database, activity, ...screen });
    const ctx = createCtx(s.userId);
    await bot.sendCallback(ctx, 'm:slime');
    expect(buttons(ctx.out.edits[0].extra)).toContain('bk:o');
    await bot.sendCallback(ctx, 'bk:o');
    expect(buttons(ctx.out.edits[1].extra)).toContain('bk:lit');
    await bot.sendCallback(ctx, 'bk:lit');
    expect(ctx.out.edits[2].text).toContain('Грамотность');
    await bot.sendCallback(ctx, 'bk:w');
    await bot.sendCallback(ctx, 'bk:ws:cooking');
    expect(buttons(ctx.out.edits[4].extra)).toContain('bk:wm:cooking:0');
    await give(s, 'papyrus', 3);
    await bot.sendCallback(ctx, 'bk:wm:cooking:0');
    expect((await players.getSlime(database, s.id)).activity).toMatchObject({ type: 'book', op: 'write', skill: 'cooking' });
  });
});
