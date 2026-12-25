// Массовое управление слаймами (GDD §4.2): плата за указ, колокол, общие сценарии рода, «Поесть со склада».
// Нужна DATABASE_URL_TEST (все таблицы в ней очищаются!).

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createAfkService } = require('../../src/services/afkService');
const { createCombatService } = require('../../src/services/combatService');
const { createScheduler } = require('../../src/worker/scheduler');
const { ensurePlayer } = require('../../src/services/playerService');
const { skip } = require('../../src/services/tutorialService');
const { renderMessage } = require('../../src/worker/sender');
const decreeService = require('../../src/services/decreeService');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerBuildingHandlers } = require('../../src/handlers/building-handlers');
const { registerHoldingsHandlers } = require('../../src/handlers/holdings-handlers');
const { registerAfkHandlers } = require('../../src/handlers/afk-handlers');
const { registerDecreeHandlers } = require('../../src/handlers/decree-handlers');
const { registerBellHandlers } = require('../../src/handlers/bell-handlers');
const treasury = require('../../src/repositories/treasury');
const shared = require('../../src/services/sharedScenarioService');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const land = require('../../src/repositories/land');
const world = require('../../src/repositories/world');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const MIN = 60 * 1000;

describeDb('массовое управление слаймами (PostgreSQL)', () => {
  let clock;
  let activity;
  let afk;
  let scheduler;
  let bot;
  let lands; // [{ id, name, cells: [{q,r}] }] — ничьи территории вне стартовой зоны
  let nextUser = 81000;
  let nextLand = 0;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.INSPIRATION_MODE = 'test';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, buildings, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    lands = (await database.query(`
      SELECT t.id, t.name_ru AS name, json_agg(json_build_object('q', c.q, 'r', c.r) ORDER BY c.q, c.r) AS cells
        FROM territories t JOIN cells c ON c.territory_id = t.id AND c.terrain IN ('meadow', 'field')
       WHERE NOT t.is_starter_zone GROUP BY t.id HAVING count(*) >= 3 ORDER BY t.id`)).rows;
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  beforeEach(async () => {
    clock = createFakeClock(NEUTRAL_TIME);
    const movement = createMovementService({ database, clock });
    activity = createActivityService({ database, clock, rngFor: () => ({ next: () => 0 }) });
    const combat = createCombatService({ database, clock });
    afk = createAfkService({ database, clock, movement, activity, combat });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, [afk.THINK_EVENT]: afk.handleThinkEvent, [decreeService.UPKEEP_EVENT]: (db, e) => decreeService.handleUpkeepEvent(db, e, clock.now()), [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, [movement.STEP_EVENT]: movement.handleStepEvent,
        [combat.TURN_EVENT]: combat.handleTurnEvent, [combat.REVIVE_EVENT]: combat.handleReviveEvent, [combat.SEARCH_EVENT]: combat.handleSearchEvent }
    });
    bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    for (const register of [registerBuildingHandlers, registerHoldingsHandlers, registerAfkHandlers, registerDecreeHandlers, registerBellHandlers]) {
      register(bot, { database, movement, activity, afk, combat, ...screen });
    }
    await database.query('DELETE FROM outbox');
  });

  /** Новый род: слайм на клетке at, путь новичка пройден. */
  async function newSlime(at) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.transaction((db) => skip(db, nextUser));
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, at.q, at.r]);
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  /** Ещё один слайм того же рода. */
  async function kin(slime, name, at) {
    const { id } = await players.createSlime(database, { houseId: slime.house_id, name, q: at.q, r: at.r });
    return players.getSlime(database, id);
  }
  async function built(kind, slime, tr, at) {
    const b = await land.createBuilding(database, { territoryId: tr.id, q: at.q, r: at.r, kind, houseId: slime.house_id });
    await land.setStatus(database, b.id, 'active', { completedAt: clock.now(), durability: 100 });
    return land.getBuilding(database, b.id);
  }
  const tx = (fn) => database.transaction(fn);
  const freshLand = () => lands[nextLand++];
  const last = (ctx) => ctx.out.edits.at(-1);
  const messages = async (userId) => (await database.query('SELECT payload FROM outbox WHERE chat_id = $1 ORDER BY id', [userId])).rows.map((r) => r.payload);

  const run = async (minutes) => {
    for (let i = 0; i < minutes; i++) { clock.advance(MIN); while (await scheduler.runOnce()) { /* созревшие события */ } }
  };
  const copper = (houseId) => treasury.count(database, houseId, 'coin_copper');
  const texts = (kb) => kb.reply_markup.inline_keyboard.flat().map((b) => b.text);

  test('указ: 10 медных за издание, 5 в сутки; не хватило — снят с сообщением; отменённый не платит', async () => {
    const tr = freshLand();
    const me = await newSlime(tr.cells[0]);
    await land.setOwner(database, tr.id, me.house_id, clock.now());
    const issue = (kind) => tx((db) => decreeService.issue(db, me.house_id, kind, { now: clock.now() }));
    await expect(issue('food')).rejects.toMatchObject({ code: 'no_money' });
    expect(await decreeService.getDecree(database, me.house_id)).toBeNull();
    await treasury.add(database, me.house_id, 'coin_copper', 17);
    await issue('food');
    expect(await copper(me.house_id)).toBe(7);
    const day = async () => { clock.advance(24 * 60 * MIN); while (await scheduler.runOnce()) { /* сутки */ } };
    await day();
    expect(await copper(me.house_id)).toBe(2);
    expect(await decreeService.getDecree(database, me.house_id)).toMatchObject({ kind: 'food' });
    await day();
    expect(await copper(me.house_id)).toBe(2);
    expect(await decreeService.getDecree(database, me.house_id)).toBeNull();
    const msg = (await messages(me.userId)).filter((p) => p.key === 'decree.no_upkeep');
    expect(msg).toHaveLength(1);
    expect(renderMessage(msg[0], 'ru')).toMatch(/Еда.*не хватило 5 медных/);

    await treasury.add(database, me.house_id, 'coin_copper', 28); // 30
    await issue('food');
    await tx((db) => decreeService.cancel(db, me.house_id));
    await day();
    expect(await copper(me.house_id)).toBe(20);
  });

  test('колокол: 5 медных, слаймы приходят, ждут час и возвращаются к делам; второй раз — перерыв', async () => {
    const tr = freshLand();
    const me = await newSlime(tr.cells[0]);
    const two = await kin(me, 'Второй', tr.cells[1]);
    const held = await kin(me, 'Стоит', tr.cells[1]);
    await players.setHold(database, held.id, true);
    await built('manor', me, tr, tr.cells[2]);
    await land.setOwner(database, tr.id, me.house_id, clock.now());
    const ctx = createCtx(me.userId);
    await bot.sendCallback(ctx, 'bl:o');
    expect(last(ctx).text).toContain('Удар — 5');
    const place = buttons(last(ctx).extra).find((b) => b.startsWith('bl:p:m'));
    await bot.sendCallback(ctx, place);
    expect(last(ctx).text).toMatch(/Стоит.*⚓/);
    expect(texts(last(ctx).extra)).toContainEqual(expect.stringContaining('Ударить (2)'));
    const go = buttons(last(ctx).extra).find((b) => b.startsWith('bl:g:'));
    await bot.sendCallback(ctx, go); // казна пуста
    expect(ctx.out.answers.at(-1)).toMatchObject({ show_alert: true, text: expect.stringContaining('нужно 5') });
    await treasury.add(database, me.house_id, 'coin_copper', 12);
    await bot.sendCallback(ctx, go);
    expect(last(ctx).text).toContain('Идут слаймы: 2');
    expect(await copper(me.house_id)).toBe(7);
    await bot.sendCallback(ctx, go);
    expect(ctx.out.answers.at(-1)).toMatchObject({ show_alert: true, text: expect.stringContaining('через') });
    expect(await copper(me.house_id)).toBe(7);

    let came = false;
    for (let i = 0; i < 40 && !came; i++) {
      await run(5);
      const both = await Promise.all([me.id, two.id].map((id) => players.getSlime(database, id)));
      came = both.every((s) => s.bell_wait_until && s.q === tr.cells[2].q && s.r === tr.cells[2].r);
    }
    expect(came).toBe(true);
    await run(75);
    expect((await players.getSlime(database, me.id)).bell_until).toBeNull();
    expect((await players.getSlime(database, held.id)).bell_until).toBeNull();
  });

  test('общий сценарий: сохранить, имя занято, раздать копии; правка общего копий не меняет', async () => {
    const tr = freshLand();
    const me = await newSlime(tr.cells[0]);
    const two = await kin(me, 'Третий', tr.cells[1]);
    await items.saveSkill(database, me.id, 'foraging', { practice: 5, manual_successes: 5, mastered_at: clock.now() }, clock.now());
    const id = await afk.addPreset(me.id, 'forage_eat', 'Ягоды');
    const ctx = createCtx(me.userId);
    await bot.sendCallback(ctx, `hc:s:${id}`);
    expect(last(ctx).text).toContain('📚 <b>Ягоды</b>');
    await bot.sendCallback(ctx, `hc:s:${id}`);
    expect(last(ctx).text).toContain('Заменить его?');
    const [sc] = await shared.list(database, me.house_id);
    await bot.sendCallback(ctx, `hc:a:${sc.id}`);
    expect(last(ctx).text).toContain('Третий: 🔒 выключен');
    const all = buttons(last(ctx).extra).filter((b) => b.startsWith(`hc:a:${sc.id}:`)).at(-1);
    await bot.sendCallback(ctx, all);
    await bot.sendCallback(ctx, buttons(last(ctx).extra).find((b) => b.startsWith('hc:g:')));
    expect(last(ctx).text).toContain('получили слаймы: 2');
    const copy = (await players.getSlime(database, two.id)).behavior.scenarios;
    expect(copy).toMatchObject([{ name: 'Ягоды', enabled: false }]);
    expect((await players.getSlime(database, me.id)).behavior.scenarios).toHaveLength(1);
    await bot.sendCallback(ctx, `hc:dy:${sc.id}`);
    expect(await shared.list(database, me.house_id)).toEqual([]);
    expect((await players.getSlime(database, two.id)).behavior.scenarios).toEqual(copy);
    // Чужой род общий сценарий не видит.
    const alien = await newSlime(tr.cells[0]);
    await expect(tx((db) => shared.apply(db, alien.house_id, sc.id, [alien.id]))).rejects.toMatchObject({ code: 'shared_gone' });
  });

  test('«Поесть со склада» — кнопками и в АФК; чужой склад не трогает', async () => {
    const tr = freshLand();
    const me = await newSlime(tr.cells[1]);
    const store = await built('manor', me, tr, tr.cells[1]);
    await database.query("INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ('berries', 4, 3, 'storage', $1), ('flatbread', 2, 3, 'storage', $1)", [store.id]);
    const id = await afk.addPreset(me.id, null, 'Обед');
    const ctx = createCtx(me.userId);
    await bot.sendCallback(ctx, `k:es:${id}`);
    await bot.sendCallback(ctx, `k:ev:${id}:any:1:3`);
    expect((await players.getSlime(database, me.id)).behavior.scenarios[0].steps).toEqual([{ type: 'eat_store', food: 'any', minQuality: 1, slots: 3 }]);
    await afk.toggleScenario(me.id, id);
    await afk.setAfk(me.id, true);
    await run(3);
    const left = (await database.query("SELECT type_key, quantity FROM items WHERE container_type = 'storage' AND container_id = $1 ORDER BY type_key", [store.id])).rows;
    expect(left).toMatchObject([{ type_key: 'berries', quantity: 3 }, { type_key: 'flatbread', quantity: 1 }]);
    const alien = await newSlime(tr.cells[1]);
    const { rows: [item] } = await database.query("SELECT id FROM items WHERE container_type = 'storage' AND container_id = $1 LIMIT 1", [store.id]);
    await expect(activity.eatFromStorage(alien.id, item.id)).rejects.toMatchObject({ code: 'not_food' });
  });
});
