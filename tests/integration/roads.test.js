// Мощёные дороги (GDD §3.9.10): стройка, движение, разрушение, починка, содержание, экран. Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createScheduler } = require('../../src/worker/scheduler');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx } = require('../utils/fake-bot');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerRoadHandlers } = require('../../src/handlers/road-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const { renderMessage } = require('../../src/worker/sender');
const { describeNeighbourhood } = require('../../src/handlers/map-describe');
const { worldChunk } = require('../../src/views/worldView');
const roadService = require('../../src/services/roadService');
const roadsRepo = require('../../src/repositories/roads');
const items = require('../../src/repositories/items');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const world = require('../../src/repositories/world');
const { translate } = require('../../src/locales');
const hex = require('../../src/sim/hex');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const MIN = 60 * 1000;

describeDb('мощёные дороги (PostgreSQL)', () => {
  const tx = (fn) => database.transaction(fn);
  let nextUser = 64000;
  let clock; let activity; let movement; let scheduler; let bot;
  let a; let b; let dir; // две соседние луговые клетки одной ничьей территории
  let back;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, slime_perks, outbox, journal_entries, buildings, slimes, houses,
      scheduled_events, cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await tx((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    const { rows } = await database.query(`SELECT c.q, c.r, c.terrain, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND c.terrain = 'meadow' ORDER BY c.q, c.r`);
    for (const x of rows) {
      const y = rows.find((c) => c.territory_id === x.territory_id && hex.distance(c, x) === 1);
      if (y) { a = x; b = y; break; }
    }
    dir = hex.directionTo(a, b);
    back = hex.directionTo(b, a);
  });
  afterAll(() => database.close());

  beforeEach(async () => {
    await database.query('DELETE FROM roads');
    await database.query('DELETE FROM alliances');
    await database.query('DELETE FROM outbox');
    await database.query('UPDATE slimes SET q = 0, r = 0, activity = NULL, activity_event_id = NULL');
    await database.query('DELETE FROM scheduled_events');
    clock = createFakeClock(NEUTRAL_TIME);
    activity = createActivityService({ database, clock });
    movement = createMovementService({ database, clock });
    scheduler = createScheduler({ database, clock, handlers: { ...BACKGROUND_NOOP, 'slime.step': movement.handleStepEvent, 'slime.activity': activity.handleActivityEvent } });
    bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerRoadHandlers(bot, { database, activity, ...screen });
  });

  async function newSlime(cell, bag = {}) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cell.q, cell.r]);
    await database.query("DELETE FROM items WHERE container_type = 'slime' AND container_id = $1", [slime.id]);
    for (const [typeKey, quantity] of Object.entries(bag)) await items.addToInventory(database, slime.id, { typeKey, quantity });
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  const own = (houseId) => database.query('UPDATE territories SET owner_house_id = $2 WHERE id = $1', [a.territory_id, houseId]);
  const bag = async (s) => Object.fromEntries((await items.listInventory(database, s.id)).map((i) => [i.type_key, Number(i.quantity)]));
  const road = () => roadsRepo.getRoad(database, a, b);
  const wait = async (min) => { clock.advance(min * MIN); while (await scheduler.runOnce()) { /* занятия */ } };
  const outbox = async (s, key) => (await database.query("SELECT payload FROM outbox WHERE chat_id = $1 AND payload->>'key' = $2 ORDER BY id", [s.userId, key])).rows.map((r) => r.payload);

  test('стройка на своей земле: материалы из сумки, дорога, сообщение; второй раз — нельзя', async () => {
    const s = await newSlime(a, { stone: 7, wood: 4 });
    await own(null);
    await expect(activity.startRoad(s.id, 'build', dir)).rejects.toMatchObject({ code: 'road_not_own_land' });
    await own(s.house_id);
    await activity.startRoad(s.id, 'build', dir);
    expect(await bag(s)).toEqual({ stone: 1 });
    expect(await road()).toBeNull();
    await wait(31);
    expect(await road()).toMatchObject({ status: 'active', house_id: s.house_id });
    const [msg] = await outbox(s, 'road.done_build');
    expect(renderMessage(msg, 'ru')).toContain(translate('ru', `dir.${dir}`));
    await expect(activity.startRoad(s.id, 'build', dir)).rejects.toMatchObject({ code: 'road_exists' });
    await expect(activity.startRoad(s.id, 'break', dir)).rejects.toMatchObject({ code: 'road_own' });
    await expect(activity.startRoad(s.id, 'repair', dir)).rejects.toMatchObject({ code: 'road_intact' });
  });

  test('мало материалов — отказ; остановил — вернулись; земля ушла за время стройки — вернулись', async () => {
    const poor = await newSlime(a, { stone: 6, wood: 3 });
    await own(poor.house_id);
    await expect(activity.startRoad(poor.id, 'build', dir)).rejects.toMatchObject({ code: 'no_inputs' });
    expect(await bag(poor)).toEqual({ stone: 6, wood: 3 });
    await items.addToInventory(database, poor.id, { typeKey: 'wood', quantity: 1 });
    await activity.startRoad(poor.id, 'build', dir);
    await activity.stop(poor.id);
    expect(await bag(poor)).toEqual({ stone: 6, wood: 4 });
    await activity.startRoad(poor.id, 'build', dir);
    await own(null);
    await wait(31);
    expect(await road()).toBeNull();
    expect(await bag(poor)).toEqual({ stone: 6, wood: 4 });
    expect(renderMessage((await outbox(poor, 'road.failed'))[0], 'ru')).toContain('на земле своей страны');
  });

  test('вассал строит на земле господина; через реку — нельзя', async () => {
    const liege = await newSlime({ q: 0, r: 0 });
    const vassal = await newSlime(a, { stone: 6, wood: 4 });
    await own(liege.house_id);
    await expect(activity.startRoad(vassal.id, 'build', dir)).rejects.toMatchObject({ code: 'road_not_own_land' });
    await database.query('UPDATE houses SET liege_house_id = $2 WHERE id = $1', [vassal.house_id, liege.house_id]);
    await activity.startRoad(vassal.id, 'build', dir);
    await wait(31);
    expect(await road()).toMatchObject({ house_id: vassal.house_id });
    const river = (await database.query("SELECT q, r FROM cells WHERE terrain = 'river'")).rows;
    const shore = (await database.query("SELECT q, r, territory_id FROM cells WHERE terrain = 'riverbank' ORDER BY q, r")).rows
      .find((c) => river.some((x) => hex.distance(c, x) === 1));
    const water = river.find((x) => hex.distance(shore, x) === 1);
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [liege.id, shore.q, shore.r]);
    await expect(activity.startRoad(liege.id, 'build', hex.directionTo(shore, water))).rejects.toMatchObject({ code: 'road_terrain' });
  });

  test('шаг по дороге вдвое быстрее и легче, для чужого тоже и в обе стороны; по разрушенной — обычный', async () => {
    const owner = await newSlime({ q: 0, r: 0 });
    await roadsRepo.createRoad(database, a, b, owner.house_id);
    const stepOf = async (from, d) => {
      const s = await newSlime(from);
      await database.query('UPDATE slimes SET fatigue = 0 WHERE id = $1', [s.id]);
      const { firstStepAt } = await movement.startStep(s.id, d, from);
      const ms = firstStepAt - clock.now();
      await wait(60);
      return [ms / MIN, Number((await players.getSlime(database, s.id)).fatigue)];
    };
    const there = await stepOf(a, dir);
    const home = await stepOf(b, back);
    await roadsRepo.setStatus(database, (await road()).id, 'broken');
    const plain = await stepOf(a, dir);
    expect(there[0]).toBeCloseTo(plain[0] / 2);
    expect(home[0]).toBeCloseTo(plain[0] / 2);
    expect(there[1]).toBeCloseTo(plain[1] / 2);
    expect(plain[1]).toBeGreaterThan(0);
  });

  test('чужак ломает: хозяину — в начале и в конце; защитник на клетке и союз — не дают', async () => {
    const owner = await newSlime({ q: 0, r: 0 });
    const thief = await newSlime(a);
    await own(owner.house_id);
    await roadsRepo.createRoad(database, a, b, owner.house_id);
    const pair = [owner.house_id, thief.house_id].sort((x, y) => x - y);
    await database.query('INSERT INTO alliances (a_house_id, b_house_id) VALUES ($1, $2)', pair);
    await expect(activity.startRoad(thief.id, 'break', dir)).rejects.toMatchObject({ code: 'road_ally' });
    await database.query('DELETE FROM alliances');

    await activity.startRoad(thief.id, 'break', dir);
    const [alarm] = await outbox(owner, 'road.alarm');
    expect(alarm.params.min).toBe(20);
    expect(renderMessage(alarm, 'ru')).not.toContain('{{');
    // Защитник пришёл до конца — дорога цела.
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [owner.id, a.q, a.r]);
    await wait(21);
    expect((await road()).status).toBe('active');
    expect(await outbox(owner, 'road.broken_by')).toEqual([]);
    await expect(activity.startRoad(thief.id, 'break', dir)).rejects.toMatchObject({ code: 'road_defended' });

    await database.query('UPDATE slimes SET q = 0, r = 0 WHERE id = $1', [owner.id]);
    await activity.startRoad(thief.id, 'break', dir);
    await wait(21);
    expect((await road()).status).toBe('broken');
    expect(await outbox(owner, 'road.broken_by')).toHaveLength(1);
    await expect(activity.startRoad(thief.id, 'break', dir)).rejects.toMatchObject({ code: 'no_road' });
  });

  test('чинит кто угодно за полцены с любого конца; содержит прежний род', async () => {
    const owner = await newSlime({ q: 0, r: 0 });
    await own(owner.house_id);
    const { id } = await roadsRepo.createRoad(database, a, b, owner.house_id);
    await roadsRepo.setStatus(database, id, 'broken');
    const guest = await newSlime(b, { stone: 3, wood: 2 });
    await activity.startRoad(guest.id, 'repair', back);
    expect(await bag(guest)).toEqual({});
    await wait(16);
    expect(await road()).toMatchObject({ status: 'active', house_id: owner.house_id });
  });

  test('содержание: заплатили — цела; не хватило — разрушена и одно сообщение; земля сменила хозяина — платит он', async () => {
    const owner = await newSlime(a);
    const next = await newSlime({ q: 0, r: 0 });
    await own(owner.house_id);
    await roadsRepo.createRoad(database, a, b, owner.house_id);
    const store = async (s, n, cell) => {
      const { rows: [x] } = await database.query(
        "INSERT INTO buildings (territory_id, q, r, house_id, kind, status, durability) VALUES ($1, $2, $3, $4, 'storage', 'active', 100) RETURNING id", [a.territory_id, cell.q, cell.r, s.house_id]);
      for (const typeKey of ['stone', 'wood']) {
        await database.query("INSERT INTO items (container_type, container_id, type_key, quantity, quality) VALUES ('storage', $1, $2, $3, 1)", [x.id, typeKey, n]);
      }
      return x.id;
    };
    const left = async (id, key = 'stone') => (await database.query("SELECT coalesce(sum(quantity), 0)::int AS n FROM items WHERE container_type = 'storage' AND container_id = $1 AND type_key = $2", [id, key])).rows[0].n;
    const mine = await store(owner, 1, a);
    expect(await tx((db) => roadService.collectUpkeep(db))).toEqual({ paid: 1, broken: 0 });
    expect(await left(mine)).toBe(0);
    expect(await left(mine, 'wood')).toBe(1); // дерево на содержание не идёт (решение владельца 2026-12-26)
    // Земля перешла другому роду — платит он, дорога его.
    await own(next.house_id);
    const theirs = await store(next, 1, b);
    expect(await tx((db) => roadService.collectUpkeep(db))).toEqual({ paid: 1, broken: 0 });
    expect(await left(theirs)).toBe(0);
    expect((await road()).house_id).toBe(next.house_id);
    expect(await tx((db) => roadService.collectUpkeep(db))).toEqual({ paid: 0, broken: 1 });
    expect((await road()).status).toBe('broken');
    const [msg] = await outbox(next, 'road.upkeep_failed');
    expect(renderMessage(msg, 'ru')).toContain('Разрушено: 1');
    expect(await tx((db) => roadService.collectUpkeep(db))).toEqual({ paid: 0, broken: 0 }); // разрушенная не платит
    await database.query("DELETE FROM buildings WHERE id IN ($1, $2)", [mine, theirs]);
  });

  test('экран «Дороги», кнопка стройки, описание для незрячих', async () => {
    const s = await newSlime(a, { stone: 6, wood: 4 });
    await own(s.house_id);
    const press = async (data) => {
      const ctx = createCtx(s.userId);
      await bot.sendCallback(ctx, data);
      return ctx.out;
    };
    const shown = await press('rd:o');
    const text = JSON.stringify(shown.edits);
    expect(text).toContain('Мощёные дороги');
    expect(text).toContain(`rd:go:build:${dir}`);
    expect(text).not.toContain('{{');
    await press(`rd:go:build:${dir}`);
    expect((await players.getSlime(database, s.id)).activity).toMatchObject({ type: 'road', op: 'build', dir });
    await wait(31);
    const t = (key, params) => translate('ru', key, params);
    expect(await describeNeighbourhood(database, await players.getSlime(database, s.id), { t, lang: 'ru', now: clock.now() })).toContainEqual(expect.stringContaining('мощёная дорога'));
  });

  test('карта сайта: своя дорога видна, чужая в тумане — нет', async () => {
    const s = await newSlime(a);
    await roadsRepo.createRoad(database, a, b, s.house_id);
    const stranger = await newSlime({ q: 0, r: 0 });
    const chunk = async (x) => {
      const { rows: [house] } = await database.query('SELECT * FROM houses WHERE id = $1', [x.house_id]);
      return worldChunk(database, { user: await players.getUser(database, x.userId), house }, { q: a.q, r: a.r, radius: 4, now: clock.now() });
    };
    expect((await chunk(s)).roads).toEqual([{ a: { q: a.q, r: a.r }, b: { q: b.q, r: b.r }, broken: false, building: false }]);
    expect((await chunk(stranger)).roads).toEqual([]); // далеко, в тумане

    // Строящаяся (GDD §3.9.10): видна, пока слайм мостит; прервал — исчезла.
    await database.query('DELETE FROM roads');
    await database.query('UPDATE slimes SET activity = $2 WHERE id = $1', [s.id, JSON.stringify({ type: 'road', op: 'build', dir })]);
    expect((await chunk(s)).roads).toEqual([{ a: { q: a.q, r: a.r }, b: { q: b.q, r: b.r }, broken: false, building: true }]);
    expect((await chunk(stranger)).roads).toEqual([]);
    await database.query('UPDATE slimes SET activity = NULL WHERE id = $1', [s.id]);
    expect((await chunk(s)).roads).toEqual([]);
  });
});
