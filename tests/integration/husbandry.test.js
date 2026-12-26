// Фермерские постройки (GDD §3.9.11): стройка, первые животные, влияние на округу, работник, разбой, запустение, экраны.
// Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createScheduler } = require('../../src/worker/scheduler');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerBuildingHandlers } = require('../../src/handlers/building-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const { renderMessage } = require('../../src/worker/sender');
const { buildingModel } = require('../../src/views/houseView');
const houseService = require('../../src/services/houseService');
const landService = require('../../src/services/landService');
const jobService = require('../../src/services/jobService');
const husbandry = require('../../src/services/husbandryService');
const items = require('../../src/repositories/items');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const world = require('../../src/repositories/world');
const worldSim = require('../../src/sim/world');
const sim = require('../../src/sim/husbandry');
const { JOBS } = require('../../src/constants/jobs');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const HOUR = 60 * 60 * 1000;

describeDb('фермерские постройки (PostgreSQL)', () => {
  const prevMode = process.env.INSPIRATION_MODE;
  const tx = (fn) => database.transaction(fn);
  let nextUser = 73000;
  let meadows;
  let used = 0;
  let clock; let activity; let scheduler; let bot;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    delete process.env.INSPIRATION_MODE;
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, slime_perks, outbox, journal_entries, buildings, slimes, houses,
      scheduled_events, cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await tx((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    ({ rows: meadows } = await database.query(`SELECT DISTINCT ON (c.territory_id) c.q, c.r, c.territory_id FROM cells c
      JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND t.owner_house_id IS NULL AND c.terrain = 'meadow' ORDER BY c.territory_id, c.q, c.r LIMIT 16`));
    // Весна: до зимы три недели, скот пасётся сам.
    let t = Date.now();
    while (worldSim.seasonAt(new Date(t)).key !== 'spring') t += HOUR;
    clock = createFakeClock(new Date(t + HOUR));
    activity = createActivityService({ database, clock, rngFor: () => ({ next: () => 0.5 }) });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, 'slime.think': async () => 'done' }
    });
    bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    registerBuildingHandlers(bot, { database, activity, ...screen });
  });

  afterAll(async () => {
    if (prevMode !== undefined) process.env.INSPIRATION_MODE = prevMode;
    await database.close();
  });

  async function newSlime(cell) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3, inspired_until = $4 WHERE id = $1', [slime.id, cell.q, cell.r, new Date(clock.now().getTime() + 90 * 24 * HOUR)]);
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  const outbox = async (chatId) => (await database.query('SELECT payload FROM outbox WHERE chat_id = $1 ORDER BY id', [chatId])).rows.map((r) => r.payload);
  const storageOf = async (b) => Object.fromEntries((await database.query(
    "SELECT type_key, sum(quantity)::int AS n FROM items WHERE container_type = 'storage' AND container_id = $1 GROUP BY type_key", [b.id])).rows.map((r) => [r.type_key, r.n]));
  const bagOf = async (s) => items.countByType(database, s.id);
  const put = (b, type, n) => database.query("INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ($1, $2, 3, 'storage', $3)", [type, n, b.id]);
  const fresh = (b) => land.getBuilding(database, b.id);
  /** Подправить двор: поставить нужное состояние на сейчас. */
  async function setYard(b, patch) {
    const now = await fresh(b);
    await tx((db) => husbandry.save(db, b.id, { ...sim.yardOf(now, clock.now()), ...patch, at: clock.now().toISOString() }));
  }
  async function build(kind) {
    const cell = meadows[used++];
    const owner = await newSlime(cell);
    await land.setOwner(database, cell.territory_id, owner.house_id, clock.now());
    const site = await tx((db) => landService.startSite(db, owner, kind));
    await tx((db) => landService.completeBuilding(db, site, clock.now()));
    return { owner, cell, b: await land.getBuilding(database, site.id) };
  }
  async function run(minutes) {
    for (let m = 0; m < minutes; m += 60) {
      clock.advance(HOUR);
      while (await scheduler.runOnce()) { /* события */ }
    }
  }
  async function hire({ owner, b, cell }) {
    const job = await tx((db) => jobService.openVacancy(db, owner, b.id));
    const w = await newSlime(cell);
    const app = await tx((db) => jobService.apply(db, w, job.id, clock.now()));
    await tx((db) => jobService.decide(db, owner, app.id, true, clock.now()));
    await database.query('DELETE FROM outbox');
    return w;
  }
  async function shift(w) {
    await activity.startShift(w.id);
    await run(JOBS.shiftMinutes);
    const [msg] = await outbox(w.userId);
    return { msg, lines: Object.fromEntries(msg.lines.map((l) => [l.key, l])) };
  }

  test('готова — первые животные на месте, все ресурсы клетки уничтожены, в округу выходит своё зверьё', async () => {
    const { owner, cell, b } = await build('pasture');
    expect(b.state.yard).toMatchObject({ heads: 2, goods: 0 });
    const info = await world.getCellInfo(database, cell.q, cell.r);
    expect(info.spoiled.length).toBeGreaterThan(1);
    expect(require('../../src/sim/gathering').gatherablesAt('meadow', { spoiled: info.spoiled })).toEqual([]);
    expect(info.pollution).toEqual({ feral_sheep: 0.25 });
    const msg = (await outbox(owner.userId)).find((m) => m.key === 'build.done_yard');
    expect(renderMessage(msg, 'ru')).toContain('Пастбище');
    // Сменили животных — новое стадо с начала, в округе — другой монстр.
    await setYard(b, { heads: 5 });
    await tx((db) => husbandry.setAnimal(db, owner, b.id, 'pig', clock.now()));
    expect((await fresh(b)).state).toMatchObject({ animal: 'pig', yard: { heads: 2 } });
    expect((await world.getCellInfo(database, cell.q, cell.r)).pollution).toEqual({ feral_pig: 0.25 });
    await expect(tx((db) => husbandry.setAnimal(db, owner, b.id, 'chicken', clock.now()))).rejects.toMatchObject({ code: 'no_access' });
    const stranger = await newSlime(cell);
    await expect(tx((db) => husbandry.setAnimal(db, stranger, b.id, 'cow', clock.now()))).rejects.toMatchObject({ code: 'no_access' });
    await expect(tx((db) => husbandry.setKeep(db, stranger, b.id, 3))).rejects.toMatchObject({ code: 'no_access' });
  });

  test('ферма и курятник: сорняк и петух; на холме ферму не заложить', async () => {
    const farm = await build('farm');
    expect((await world.getCellInfo(database, farm.cell.q, farm.cell.r)).pollution).toEqual({ rogue_weed: 0.25 });
    const coop = await build('coop');
    expect(coop.b.state.yard.heads).toBe(4);
    expect((await world.getCellInfo(database, coop.cell.q, coop.cell.r)).pollution).toEqual({ feral_rooster: 0.25 });
    const { rows: [hill] } = await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND t.owner_house_id IS NULL AND c.terrain = 'hill' LIMIT 1`);
    const s = await newSlime(hill);
    await land.setOwner(database, hill.territory_id, s.house_id, clock.now());
    await expect(tx((db) => landService.startSite(db, s, 'farm'))).rejects.toMatchObject({ code: expect.any(String) });
    await expect(tx((db) => landService.startSite(db, s, 'pasture'))).resolves.toMatchObject({ kind: 'pasture' });
  });

  test('руками: корм, сбор, забой; последнюю пару не забить; чужой не хозяйничает', async () => {
    const { owner, cell, b } = await build('coop');
    const go = async (op) => { await activity.startFarm(owner.id, b.id, op); await run(60); };
    await expect(activity.startFarm(owner.id, b.id, 'feed')).rejects.toMatchObject({ code: 'no_feed' });
    await items.addToInventory(database, owner.id, { typeKey: 'wheat', quantity: 5 });
    await go('feed');
    expect((await fresh(b)).state.yard.trough).toBeGreaterThan(4);
    expect((await bagOf(owner)).wheat).toBeUndefined();
    await setYard(b, { goods: 4 });
    await go('collect');
    expect((await bagOf(owner)).egg).toBeGreaterThanOrEqual(4);
    await setYard(b, { heads: 3 });
    await go('slaughter');
    expect((await bagOf(owner)).poultry).toBe(2);
    await setYard(b, { heads: 2 });
    await expect(activity.startFarm(owner.id, b.id, 'slaughter')).rejects.toMatchObject({ code: 'last_pair' });
    await expect(activity.startFarm((await newSlime(cell)).id, b.id, 'collect')).rejects.toMatchObject({ code: expect.stringMatching(/land_closed|not_here/) });
    expect(Number((await items.getSkill(database, owner.id, 'husbandry')).practice)).toBeGreaterThan(0);
  });

  test('прервал сев — зерно вернулось', async () => {
    const { owner, b } = await build('farm');
    await items.addToInventory(database, owner.id, { typeKey: 'wild_grain', quantity: 5 });
    await items.addToInventory(database, owner.id, { typeKey: 'wheat', quantity: 5 });
    await activity.startFarm(owner.id, b.id, 'sow');
    expect(await bagOf(owner)).toEqual({ wheat: 2 }); // дикое зерно — первым
    await activity.stop(owner.id);
    expect(await bagOf(owner)).toEqual({ wild_grain: 5, wheat: 5 });
  });

  test('пастух: собирает молоко на склад постройки, забивает лишних по одной за круг', async () => {
    const p = await build('pasture');
    await tx((db) => husbandry.setAnimal(db, p.owner, p.b.id, 'cow', clock.now()));
    await tx((db) => husbandry.setKeep(db, p.owner, p.b.id, 2));
    const w = await hire(p);
    await setYard(p.b, { heads: 4, goods: 6 });
    const { msg, lines } = await shift(w);
    const stock = await storageOf(p.b);
    expect(stock.milk).toBeGreaterThanOrEqual(6);
    expect(stock.tender_meat).toBe(16);
    expect((await fresh(p.b)).state.yard.heads).toBe(2);
    expect(lines['job.line_slaughtered'].params).toEqual({ n: 2 });
    expect(renderMessage(msg, 'ru')).toContain('🥛 Молоко');
    expect(Number((await items.getSkill(database, w.id, 'husbandry')).practice)).toBeGreaterThan(0);
  });

  test('птичник: кормит со склада; зерна нет — пишет, что стадо голодало', async () => {
    const p = await build('coop');
    const w = await hire(p);
    await put(p.b, 'wild_grain', 3);
    const { lines } = await shift(w);
    expect(lines['job.line_fed'].params.n).toBeGreaterThanOrEqual(1);
    expect((await fresh(p.b)).state.yard.trough).toBeGreaterThan(0);
    await database.query("DELETE FROM items WHERE container_type = 'storage' AND container_id = $1", [p.b.id]);
    await database.query('DELETE FROM outbox');
    await setYard(p.b, { trough: 0, goods: 0 });
    await database.query('UPDATE slimes SET fatigue = 0 WHERE id = $1', [w.id]);
    expect((await shift(w)).lines).toHaveProperty(['job.line_no_feed']);
  });

  test('разбой: 30 % склада и продукции и одна голова; снова — через 6 часов; последнюю пару не увести', async () => {
    const { owner, cell, b } = await build('pasture');
    await put(b, 'wool', 10);
    await setYard(b, { heads: 4, goods: 4 });
    const thief = await newSlime(cell);
    await activity.startBanditry(thief.id, b.id);
    await run(60);
    expect(await bagOf(thief)).toMatchObject({ wool: 3 + 2, tender_meat: 4 });
    expect(await storageOf(b)).toEqual({ wool: 7 });
    expect((await fresh(b)).state.yard.heads).toBe(3);
    await expect(activity.startBanditry(thief.id, b.id)).rejects.toMatchObject({ code: 'robbed_recently' });
    clock.advance(7 * HOUR);
    await setYard(b, { heads: 2, goods: 0 });
    const other = await newSlime(cell);
    await activity.startBanditry(other.id, b.id);
    await run(60);
    expect((await fresh(b)).state.yard.heads).toBe(2);
    expect(await bagOf(other)).toEqual({ wool: 3 });
    expect((await outbox(owner.userId)).length).toBeGreaterThan(0);
  });

  test('запустение: стадо разбегается, выбор остаётся; после починки — первые животные', async () => {
    const { owner, cell, b } = await build('pasture');
    await tx((db) => husbandry.setAnimal(db, owner, b.id, 'cow', clock.now()));
    await setYard(b, { heads: 4 });
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id <> $1", [b.id]);
    await database.query('DELETE FROM outbox');
    await tx((db) => houseService.collectUpkeep(db, clock.now()));
    const left = await fresh(b);
    expect(left).toMatchObject({ status: 'neglected', state: { animal: 'cow' } });
    expect(left.state.yard).toBeUndefined();
    const msg = (await outbox(owner.userId)).find((m) => m.key === 'upkeep.neglected');
    expect(renderMessage(msg, 'ru')).toContain('Всё поголовье разбежалось');
    expect((await world.getCellInfo(database, cell.q, cell.r)).pollution).toEqual({});
    expect((await buildingModel(database, owner, b.id)).yard).toMatchObject({ lines: [{ key: 'yard.fled' }], ops: [] });

    await items.addToInventory(database, owner.id, { typeKey: 'wood', quantity: 40 });
    for (let i = 0; i < 6 && (await fresh(b)).status === 'neglected'; i++) await tx((db) => landService.restore(db, owner, b.id, clock.now()));
    const back = await fresh(b);
    expect(back.status).toBe('active');
    expect(back.state).toMatchObject({ animal: 'cow', yard: { heads: 2, goods: 0 } });
  });

  test('карточка: бот — кнопки и смена животных с вопросом; сайт — те же действия', async () => {
    const { owner, cell, b } = await build('pasture');
    await setYard(b, { heads: 3, goods: 2 });
    // Карточки считают по настоящим часам — двор на сейчас.
    await database.query(`UPDATE buildings SET state = jsonb_set(state, '{yard,at}', to_jsonb($2::text)) WHERE id = $1`, [b.id, new Date().toISOString()]);
    const ctx = createCtx(owner.userId);
    await bot.sendCallback(ctx, `h:bd:${b.id}`);
    const card = ctx.out.edits.at(-1);
    expect(card.text).toContain('Овцы: 3 из 6');
    expect(card.text).toContain('Влияние на округу');
    expect(card.text).not.toContain('Загрязнение');
    expect(buttons(card.extra)).toEqual(expect.arrayContaining([`h:f:${b.id}:collect`, `h:f:${b.id}:slaughter`, `h:fa:${b.id}:cow`, `h:fk:${b.id}:4`]));
    await bot.sendCallback(ctx, `h:fk:${b.id}:4`);
    expect((await fresh(b)).state.keep).toBe(4);
    await bot.sendCallback(ctx, `h:fa:${b.id}:cow`);
    expect(ctx.out.edits.at(-1).text).toContain('Нынешнее стадо уйдёт');
    expect((await fresh(b)).state.animal).toBeUndefined(); // только спросили
    const model = await buildingModel(database, owner, b.id);
    expect(model.harm).toMatchObject({ yard: true, monster: 'feral_sheep' });
    expect(model.actions).toEqual(expect.arrayContaining([
      { name: 'yard_op', id: Number(b.id), op: 'collect' }, { name: 'yard_animal', id: Number(b.id), animal: 'pig' }, { name: 'yard_keep', id: Number(b.id) }
    ]));
    expect((await buildingModel(database, await newSlime(cell), b.id)).actions.filter((a) => a.name.startsWith('yard'))).toEqual([]);
    await bot.sendCallback(ctx, `h:fa:${b.id}:cow:y`);
    expect((await fresh(b)).state).toMatchObject({ animal: 'cow', yard: { heads: 2 } });
  });
});
