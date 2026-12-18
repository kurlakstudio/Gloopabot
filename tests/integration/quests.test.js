// Интеграция слоя 8b: квесты и доска объявлений (техдизайн слоя 8, §3). Нужна DATABASE_URL_TEST.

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
const { registerQuestHandlers } = require('../../src/handlers/quest-handlers');
const { registerAfkHandlers } = require('../../src/handlers/afk-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const questService = require('../../src/services/questService');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const events = require('../../src/repositories/events');
const world = require('../../src/repositories/world');
const inspirationRepo = require('../../src/repositories/inspiration');
const { BUILDINGS } = require('../../src/constants/buildings');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const zeroRng = { next: () => 0 };

describeDb('слой 8b: квесты (PostgreSQL)', () => {
  let clock;
  let activity;
  let afk;
  let scheduler;
  let cell;
  let board;
  let owner;
  let giver;
  let taker;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.INSPIRATION_MODE = 'test';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, slime_perks, quest_mastery, quests, outbox, journal_entries, world_firsts,
      payments, inspiration_activations, trades, market_accounts, market_lots, shelters, site_contributions, buildings,
      raid_damage, raid_bosses, territory_reserves, slimes, houses, scheduled_events, cells, territories, districts, regions, biomes
      RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    cell = (await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND c.terrain = 'meadow' ORDER BY c.q, c.r LIMIT 1`)).rows[0];
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  beforeEach(async () => {
    clock = createFakeClock(NEUTRAL_TIME);
    activity = createActivityService({ database, clock, rngFor: () => zeroRng });
    const movement = createMovementService({ database, clock });
    const combat = createCombatService({ database, clock, rng: zeroRng });
    afk = createAfkService({ database, clock, movement, activity, combat });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, [afk.THINK_EVENT]: afk.handleThinkEvent,
        [questService.EXPIRE_EVENT]: questService.handleExpireEvent }
    });
    await database.query('DELETE FROM outbox');
  });

  let nextUser = 9800;
  async function slimeAt(c) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, c.q, c.r]);
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  const reload = async (s) => ({ ...(await players.getSlime(database, s.id)), userId: s.userId });
  const give = (s, typeKey, quantity, extra = {}) => items.addToInventory(database, s.id, { typeKey, quantity, ...extra });
  // Сколько у слайма: вещи в сумке, монеты — в казне его рода (GDD §4.4.1).
  const count = async (s, typeKey) => (await items.spendable(database, s.id))[typeKey] || 0;
  const tx = (fn) => database.transaction(fn);
  const post = (s, o) => tx((db) => questService.post(db, s, { days: 3, repeats: 1, rewardCoin: 'coin_copper', now: clock.now(), ...o }));

  test('объявление: сбор — владельцу доски, награда — в эскроу; неверные условия и нехватка монет', async () => {
    owner = await slimeAt(cell);
    await land.setOwner(database, cell.territory_id, owner.house_id, clock.now());
    const b = await land.createBuilding(database, { territoryId: cell.territory_id, q: cell.q, r: cell.r, kind: 'quest_board', houseId: owner.house_id });
    await land.setStatus(database, b.id, 'active', { durability: BUILDINGS.quest_board.durability });
    board = await land.getBuilding(database, b.id);
    giver = await slimeAt(cell);
    taker = await slimeAt(cell);

    await expect(post(giver, { template: 'deliver', params: { item: 'nothing', n: 5 }, rewardAmount: 10 })).rejects.toMatchObject({ code: 'bad_params' });
    await expect(post(giver, { template: 'deliver', params: { item: 'wood', n: 5 }, rewardAmount: 10 })).rejects.toMatchObject({ code: 'no_coins' });
    await give(giver, 'coin_copper', 50);
    const { fee } = await post(giver, { template: 'deliver', params: { item: 'wood', n: 5 }, rewardAmount: 10 });
    expect(fee).toBe(2);
    expect(await count(giver, 'coin_copper')).toBe(38); // 10 в эскроу + 2 сбора
    expect(await inspirationRepo.listStock(database, owner.house_id)).toEqual([{ type_key: 'coin_copper', quantity: 2 }]);
  });

  test('доставка: взять, сдать вещами — в ящик заказчика, награда исполнителю, квест освоен', async () => {
    const [q] = await questService.openQuests(database, board.id, clock.now());
    await expect(tx((db) => questService.take(db, giver, q.id, clock.now()))).rejects.toMatchObject({ code: 'own_quest' });
    await tx((db) => questService.take(db, taker, q.id, clock.now()));
    await expect(tx((db) => questService.handIn(db, taker, q.id, clock.now()))).rejects.toMatchObject({ code: 'not_complete' });
    await give(taker, 'wood', 7);
    expect(await tx((db) => questService.handIn(db, taker, q.id, clock.now()))).toMatchObject({ reward: 10, left: 0 });
    expect(await count(taker, 'wood')).toBe(2);
    expect(await count(taker, 'coin_copper')).toBe(10);
    expect((await questService.getQuest(database, q.id)).status).toBe('done');
    expect(await questService.isMastered(database, taker.id, q.id)).toBe(true);
    expect((await items.getSkill(database, taker.id, 'questing')).practice).toBeGreaterThan(0);
    expect((await items.getSkill(database, giver.id, 'persuasion')).practice).toBeGreaterThan(0);
    await tx((db) => questService.pickup(db, giver));
    expect(await count(giver, 'wood')).toBe(5);
  });

  test('добыча и охота — по счётчику с момента взятия; изготовление — по качеству', async () => {
    const { quest: g } = await post(giver, { template: 'gather', params: { item: 'berries', n: 1 }, rewardAmount: 3 });
    await tx((db) => questService.take(db, taker, g.id, clock.now()));
    await activity.startGather(taker.id, 'berries');
    clock.advance(60 * MIN);
    await scheduler.runOnce();
    expect(await questService.progress(database, await questService.getQuest(database, g.id))).toBeGreaterThanOrEqual(1);
    await tx((db) => questService.handIn(db, taker, g.id, clock.now()));

    const { quest: h } = await post(giver, { template: 'hunt', params: { monster: 'biter_hare', n: 1 }, rewardAmount: 3 });
    await tx((db) => questService.take(db, taker, h.id, clock.now()));
    const ownerOfTaker = await players.getSlimeOwner(database, taker.id);
    await events.addJournalEntry(database, { houseId: ownerOfTaker.house_id, slimeId: taker.id, type: 'fight.win', params: { monster: 'biter_hare' } });
    await tx((db) => questService.handIn(db, taker, h.id, clock.now()));

    const { quest: c } = await post(giver, { template: 'craft', params: { item: 'club', n: 1, quality: 3 }, rewardAmount: 5 });
    await tx((db) => questService.take(db, taker, c.id, clock.now()));
    await items.addGear(database, taker.id, { typeKey: 'club', durability: 40, quality: 2 });
    await expect(tx((db) => questService.handIn(db, taker, c.id, clock.now()))).rejects.toMatchObject({ code: 'not_complete' });
    await items.addGear(database, taker.id, { typeKey: 'club', durability: 40, quality: 4 });
    await tx((db) => questService.handIn(db, taker, c.id, clock.now()));
    const box = await questService.boxOf(database, giver.house_id, board.id);
    expect(box.find((i) => i.type_key === 'club').quality).toBe(4);
  });

  test('повтор, срок и снятие: остаток награды — в ящик заказчика', async () => {
    await give(giver, 'coin_copper', 10); // сборы доски
    const { quest: r } = await post(giver, { template: 'deliver', params: { item: 'stone', n: 1 }, rewardAmount: 2, repeats: 3 });
    await tx((db) => questService.take(db, taker, r.id, clock.now()));
    await give(taker, 'stone', 1);
    expect(await tx((db) => questService.handIn(db, taker, r.id, clock.now()))).toMatchObject({ left: 2 });
    expect((await questService.getQuest(database, r.id)).status).toBe('open');

    const { quest: x } = await post(giver, { template: 'deliver', params: { item: 'clay', n: 1 }, rewardAmount: 4 });
    const before = await count(giver, 'coin_copper');
    await tx((db) => questService.cancel(db, giver, x.id));
    clock.advance(3 * DAY + MIN);
    await scheduler.runOnce();
    while (await scheduler.runOnce()) { /* все сроки */ }
    expect((await questService.getQuest(database, r.id)).status).toBe('expired');
    // Возврат награды — в казну заказчика (GDD §4.4.1), в ящике монет нет.
    expect((await questService.boxOf(database, giver.house_id, board.id)).filter((i) => i.type_key === 'coin_copper')).toEqual([]);
    expect(await count(giver, 'coin_copper')).toBe(before + 4 + 2 * 2); // снятый + два невыполненных повтора
  });

  test('АФК: освоенный квест — шаг «Квест» берёт и сдаёт его сам', async () => {
    await give(giver, 'coin_copper', 10);
    const { quest: q } = await post(giver, { template: 'deliver', params: { item: 'reed', n: 1 }, rewardAmount: 1, repeats: 3 });
    await tx((db) => questService.take(db, taker, q.id, clock.now()));
    await give(taker, 'reed', 5);
    await tx((db) => questService.handIn(db, taker, q.id, clock.now())); // вручную — освоен
    const id = await afk.addPreset(taker.id, 'forage_eat', 'Квест');
    const s = await players.getSlime(database, taker.id);
    s.behavior.scenarios[0] = { ...s.behavior.scenarios[0], enabled: true, steps: [{ type: 'quest', questId: Number(q.id) }], refine: { repeat: false, start_if: [], stop_if: [] } };
    await players.setBehavior(database, taker.id, s.behavior);
    await afk.setAfk(taker.id, true);
    for (let i = 0; i < 6; i++) { clock.advance(20 * MIN); while (await scheduler.runOnce()) { /* … */ } }
    expect((await questService.getQuest(database, q.id)).status).toBe('done');
    expect(id).toBeTruthy();
    await afk.setAfk(taker.id, false);
  });

  test('экраны: доска в 🗺, мастер объявления, взять, сдать, «Мои квесты», шаг АФК', async () => {
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerQuestHandlers(bot, { database, ...screen });
    registerAfkHandlers(bot, { database, afk, ...screen });
    await give(giver, 'coin_copper', 20);
    await give(giver, 'coin_copper', 5);
    const g = createCtx(giver.userId);
    await bot.sendCallback(g, 'm:map');
    expect(buttons(g.out.edits[0].extra)).toContain('qb:o');
    await bot.sendCallback(g, 'qb:o');
    for (const d of ['qb:w:-:-:-:-:-:-:-:-', 'qb:w:gather:-:-:-:-:-:-:-', 'qb:w:gather:wood:-:-:-:-:-:-', 'qb:w:gather:wood:5:-:-:-:-:-',
      'qb:w:gather:wood:5:0:0:-:-:-', 'qb:w:gather:wood:5:0:0:2:-:-', 'qb:w:gather:wood:5:0:0:2:3:-', 'qb:w:gather:wood:5:0:0:2:3:1']) {
      await bot.sendCallback(g, d);
    }
    expect(g.out.answers.pop()).toContain('повешен');
    const [q] = (await questService.openQuests(database, board.id, clock.now())).filter((x) => x.template === 'gather');
    expect(q.params).toEqual({ item: 'wood', n: 5 });

    const t = createCtx(taker.userId);
    await bot.sendCallback(t, 'qb:o');
    expect(buttons(t.out.edits[0].extra)).toContain(`qb:t:${q.id}`);
    await bot.sendCallback(t, `qb:t:${q.id}`);
    await bot.sendCallback(t, `qb:h:${q.id}`);
    expect(t.out.answers.pop()).toMatchObject({ show_alert: true }); // ещё не добыто
    await bot.sendCallback(t, 'qb:my');
    expect(t.out.edits[t.out.edits.length - 1].text).toContain('сделано 0/5');

    const id = await afk.addPreset(taker.id, 'forage_eat', 'Квесты');
    await bot.sendCallback(t, `k:at:${id}:quest`);
    expect(t.out.edits[t.out.edits.length - 1].text).toContain('Освоенных квестов нет'); // действующих освоенных нет
    await database.query('INSERT INTO quest_mastery (slime_id, quest_id) VALUES ($1, $2)', [taker.id, q.id]);
    await bot.sendCallback(t, `k:at:${id}:quest`);
    const last = t.out.edits[t.out.edits.length - 1];
    expect(last.text).toContain('Какой квест');
    expect(buttons(last.extra)).toContain(`k:lq:${id}:${q.id}`);
    await bot.sendCallback(t, `k:lq:${id}:${q.id}`);
    expect(t.out.edits[t.out.edits.length - 1].text).toContain(`Квест №${q.id}`);
  });
});
