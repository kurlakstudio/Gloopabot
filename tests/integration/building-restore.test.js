// Содержание и ремонт построек (GDD §3.9.5, баг владельца 2026-12-14 «усадьбу в запустении не
// починить»): сдача из сумки на клетке постройки, недельное содержание со всех складов рода,
// склад в запустении открыт, /admin_neglect. Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerLandHandlers } = require('../../src/handlers/land-handlers');
const { registerBuildingHandlers } = require('../../src/handlers/building-handlers');
const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const houseService = require('../../src/services/houseService');
const demolishService = require('../../src/services/demolishService');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { BUILDINGS } = require('../../src/constants/buildings');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const zeroRng = { next: () => 0 };

describeDb('содержание и ремонт построек (PostgreSQL)', () => {
  let clock;
  let cells;
  let bot;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, world_firsts, payments, inspiration_activations,
      trades, shelters, site_contributions, buildings, raid_damage, raid_bosses, territory_reserves, slimes, houses,
      scheduled_events, cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    const { rows } = await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c WHERE c.territory_id =
      (SELECT c2.territory_id FROM cells c2 JOIN territories t ON t.id = c2.territory_id
        WHERE NOT t.is_starter_zone AND c2.terrain NOT IN ('river', 'mountain', 'sea')
        GROUP BY c2.territory_id HAVING count(*) >= 7 ORDER BY c2.territory_id LIMIT 1)
      AND c.terrain NOT IN ('river', 'mountain', 'sea') ORDER BY c.q, c.r`);
    cells = rows;
    clock = createFakeClock(NEUTRAL_TIME);
    const activity = createActivityService({ database, clock, rngFor: () => zeroRng });
    const movement = createMovementService({ database, clock });
    bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLandHandlers(bot, { database, activity, ...screen });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    registerAdminHandlers(bot, { database });
  });

  afterAll(async () => {
    await database.close();
  });

  let nextUser = 9500;
  async function slimeAt(cell) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cell.q, cell.r]);
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  const moveTo = async (s, cell) => {
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [s.id, cell.q, cell.r]);
    return { ...(await players.getSlime(database, s.id)), userId: s.userId };
  };
  const give = (s, typeKey, quantity) => items.addToInventory(database, s.id, { typeKey, quantity });
  const count = async (s, typeKey) => (await items.countByType(database, s.id))[typeKey] || 0;
  async function built(kind, cell, houseId) {
    const b = await land.createBuilding(database, { territoryId: cell.territory_id, q: cell.q, r: cell.r, kind, houseId });
    await land.setStatus(database, b.id, 'active', { completedAt: clock.now(), durability: BUILDINGS[kind].durability });
    return land.getBuilding(database, b.id);
  }
  const lastAlert = (ctx) => {
    const a = ctx.out.answers[ctx.out.answers.length - 1];
    return typeof a === 'string' ? a : a?.text;
  };

  test('усадьба в запустении: кнопка в карточке, издалека — «встаньте на клетку», сдача частями снимает запустение, потом ремонт', async () => {
    let owner = await slimeAt(cells[0]);
    await land.setOwner(database, cells[0].territory_id, owner.house_id, clock.now());
    const manor = await built('manor', cells[0], owner.house_id);
    // Недельное содержание без склада рода и без дерева — запустение, прочность 375/500.
    expect(await database.transaction((db) => houseService.collectUpkeep(db, clock.now()))).toEqual({ paid: 0, neglected: 1, ruined: 0 });
    expect(await land.getBuilding(database, manor.id)).toMatchObject({ status: 'neglected', durability: 375 });

    const ctx = createCtx(owner.userId);
    owner = await moveTo(owner, cells[1]);
    await bot.sendCallback(ctx, `h:bd:${manor.id}`);
    let edit = ctx.out.edits.pop();
    expect(edit.text).toContain('🧰 Собрано на содержание: 🪵 Древесина 0/10');
    expect(buttons(edit.extra)).toContain(`h:rs:${manor.id}`);
    await bot.sendCallback(ctx, `h:rs:${manor.id}`);
    expect(lastAlert(ctx)).toContain('Сдавать можно только на клетке постройки');

    owner = await moveTo(owner, cells[0]);
    await bot.sendCallback(ctx, `h:rs:${manor.id}`);
    expect(lastAlert(ctx)).toBe('В сумке нет того, что нужно. Нужно: 🪵 Древесина ×10.');
    await give(owner, 'wood', 4);
    await bot.sendCallback(ctx, `h:rs:${manor.id}`);
    expect(lastAlert(ctx)).toBe('📦 Сдано на содержание: 🪵 Древесина ×4. Ещё нужно: 🪵 Древесина ×6.');
    expect((await land.getBuilding(database, manor.id)).status).toBe('neglected');
    expect(ctx.out.edits.pop().text).toContain('🪵 Древесина 4/10');

    // Чужой род тоже может помочь (как на стройке).
    const helper = await slimeAt(cells[0]);
    await give(helper, 'wood', 20);
    const hctx = createCtx(helper.userId);
    await bot.sendCallback(hctx, `h:rs:${manor.id}`);
    expect(lastAlert(hctx)).toContain('Содержание оплачено — запустение снято');
    expect(lastAlert(hctx)).toContain('дальше можно сдать на ремонт');
    expect(await count(helper, 'wood')).toBe(14);
    expect(await land.getBuilding(database, manor.id)).toMatchObject({ status: 'active', durability: 375 });
    expect(await land.restoreStock(database, manor.id)).toEqual({});

    // Ремонт: 25 % потеряно → дерево 8, камень 8, глина 4.
    await bot.sendCallback(ctx, `h:bd:${manor.id}`);
    edit = ctx.out.edits.pop();
    expect(edit.text).toContain('🔨 Собрано на ремонт: 🪵 Древесина 0/8, 🪨 Камень 0/8, 🧱 Глина 0/4');
    await give(owner, 'stone', 8);
    await bot.sendCallback(ctx, `h:rs:${manor.id}`);
    expect(lastAlert(ctx)).toBe('🔨 Сдано на ремонт: 🪨 Камень ×8. Ещё нужно: 🪵 Древесина ×8, 🧱 Глина ×4.');
    await give(owner, 'wood', 10);
    await give(owner, 'clay', 4);
    await bot.sendCallback(ctx, `h:rs:${manor.id}`);
    expect(lastAlert(ctx)).toBe('🔨 Сдано: 🪵 Древесина ×8, 🧱 Глина ×4. Ремонт готов — прочность полная.');
    expect(await count(owner, 'wood')).toBe(2);
    expect(await land.getBuilding(database, manor.id)).toMatchObject({ status: 'active', durability: 500 });
    edit = ctx.out.edits.pop();
    expect(buttons(edit.extra)).not.toContain(`h:rs:${manor.id}`);
    await bot.sendCallback(ctx, `h:rs:${manor.id}`);
    expect(lastAlert(ctx)).toContain('Постройке ничего не нужно');
  });

  test('на ремонт сдано больше содержания, и постройка ушла в запустение — кнопка оплачивает собранным, лишнее остаётся', async () => {
    const owner = await slimeAt(cells[2]);
    const b = await built('quarry', cells[2], owner.house_id);
    await land.setStatus(database, b.id, 'neglected', { durability: 50 });
    await land.addRestoreStock(database, b.id, 'wood', 5);
    const ctx = createCtx(owner.userId);
    await bot.sendCallback(ctx, `h:rs:${b.id}`);
    expect(lastAlert(ctx)).toContain('🧰 Сдано: 🪵 Древесина ×3. Содержание оплачено');
    expect((await land.getBuilding(database, b.id)).status).toBe('active');
    expect(await land.restoreStock(database, b.id)).toEqual({ wood: 2 });
    // Регрессия: собранного не хватает, а в сумке пусто — отказ.
    await bot.sendCallback(ctx, `h:rs:${b.id}`);
    expect(lastAlert(ctx)).toContain('В сумке нет того, что нужно');
    await database.query('DELETE FROM buildings WHERE id = $1', [b.id]);
  });

  test('недельное содержание — и со склада усадьбы; без allKinds — только склад рода (регрессия)', async () => {
    const owner = await slimeAt(cells[2]);
    await land.setOwner(database, cells[2].territory_id, owner.house_id, clock.now());
    await database.query("UPDATE buildings SET status = 'ruined' WHERE status <> 'ruined'");
    const manor = await built('manor', cells[2], owner.house_id);
    await houseService.addToContainer(database, 'storage', manor.id, 'wood', 12);
    // Старое поведение для зарплат, войны, фермы: склад усадьбы не трогают.
    expect(await database.transaction((db) => houseService.takeFromStorages(db, owner.house_id, cells[2].territory_id, { wood: 1 }))).toBe(false);
    expect(await database.transaction((db) => houseService.collectUpkeep(db, clock.now()))).toEqual({ paid: 1, neglected: 0, ruined: 0 });
    expect((await houseService.listStorage(database, manor.id)).find((i) => i.type_key === 'wood').quantity).toBe(2);
  });

  test('склад усадьбы в запустении открыт; снос возвращает сданное роду', async () => {
    let owner = await slimeAt(cells[3]);
    await land.setOwner(database, cells[3].territory_id, owner.house_id, clock.now());
    await database.query("UPDATE buildings SET status = 'ruined' WHERE status <> 'ruined'");
    const manor = await built('manor', cells[3], owner.house_id);
    await land.setStatus(database, manor.id, 'neglected', { durability: 375 });
    expect(Number((await houseService.storageHere(database, owner, manor.id))?.id)).toBe(Number(manor.id));

    const tavern = await built('tavern', cells[4], owner.house_id);
    await land.setStatus(database, tavern.id, 'neglected', { durability: 225 });
    const store = await built('storage', cells[5], owner.house_id);
    owner = await moveTo(owner, cells[4]);
    await give(owner, 'wood', 3);
    await database.transaction((db) => require('../../src/services/landService').restore(db, owner, tavern.id));
    expect(await land.restoreStock(database, tavern.id)).toEqual({ wood: 3 });
    await database.transaction((db) => demolishService.demolish(db, owner, tavern.id, clock.now()));
    expect(await land.restoreStock(database, tavern.id)).toEqual({});
    const wood = (await houseService.listStorage(database, store.id)).filter((i) => i.type_key === 'wood').reduce((s, i) => s + i.quantity, 0);
    expect(wood).toBe(3 + Math.floor(BUILDINGS.tavern.cost.wood * 0.5));
  });

  test('/admin_neglect [off]: усадьба в запустении 375/500, повтор — «уже», off — работает; без усадьбы — подсказка; не админу — тишина', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '9990';
    const me = await ensurePlayer(database, { userId: 9990, firstName: 'A', language: 'ru' });
    const admin = createCtx(9990);
    admin.match = '';
    await bot.sendCommand(admin, 'admin_neglect');
    expect(admin.out.replies.pop().text).toBe('У рода нет усадьбы — сначала /admin_manor_hut.');

    await database.query("UPDATE buildings SET status = 'ruined' WHERE status <> 'ruined'");
    await land.setOwner(database, cells[6].territory_id, me.slime.house_id, clock.now());
    const manor = await built('manor', cells[6], me.slime.house_id);
    await land.addRestoreStock(database, manor.id, 'wood', 2);
    await bot.sendCommand(admin, 'admin_neglect');
    expect(admin.out.replies.pop().text).toMatch(/^🏚 Усадьба \(-?\d+, -?\d+\) в запустении, прочность 375\/500\./);
    expect(await land.getBuilding(database, manor.id)).toMatchObject({ status: 'neglected', durability: 375 });
    expect(await land.restoreStock(database, manor.id)).toEqual({});
    await bot.sendCommand(admin, 'admin_neglect');
    expect(admin.out.replies.pop().text).toMatch(/уже в запустении, прочность 375\/500\.$/);
    admin.match = 'x';
    await bot.sendCommand(admin, 'admin_neglect');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_neglect');
    admin.match = 'off';
    await bot.sendCommand(admin, 'admin_neglect');
    expect(admin.out.replies.pop().text).toMatch(/работает, прочность 500\/500\.$/);
    expect(await land.getBuilding(database, manor.id)).toMatchObject({ status: 'active', durability: 500 });
    await bot.sendCommand(admin, 'admin_neglect');
    expect(admin.out.replies.pop().text).toMatch(/и так работает/);

    const stranger = createCtx(9991);
    await ensurePlayer(database, { userId: 9991, firstName: 'S', language: 'ru' });
    stranger.match = '';
    await bot.sendCommand(stranger, 'admin_neglect');
    expect(stranger.out.replies).toHaveLength(0);
    expect((await land.getBuilding(database, manor.id)).status).toBe('active');
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });
});
