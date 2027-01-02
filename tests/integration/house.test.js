// Интеграция слоя 7b: постройки рода — склад, монетный двор, мастерские, убежища и отдых,
// таверна, ферма, содержание (техдизайн слоя 7, §6). Нужна DATABASE_URL_TEST.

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
const { registerBuildingHandlers } = require('../../src/handlers/building-handlers');
const { registerLifeHandlers } = require('../../src/handlers/life-handlers');
const { createCombatService } = require('../../src/services/combatService');
const { ensurePlayer } = require('../../src/services/playerService');
const landService = require('../../src/services/landService');
const houseService = require('../../src/services/houseService');
const { sortItems } = require('../../src/sim/itemOrder');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const treasury = require('../../src/repositories/treasury');
const world = require('../../src/repositories/world');
const { BUILDINGS } = require('../../src/constants/buildings');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
// Наборы проверяют работу построек на переработке (GDD §3.9.4, 2026-12-14) — закладываем их здесь.
const { enablePausedBuildings } = require('../utils/paused-buildings');
enablePausedBuildings();
const HOUR = 60 * 60 * 1000;
const zeroRng = { next: () => 0 };
const SPRING = '2026-12-08T09:00:00Z';
const AUTUMN = '2026-12-22T09:00:00Z';

describeDb('слой 7b: постройки рода (PostgreSQL)', () => {
  let clock;
  let activity;
  let scheduler;
  let cells; // клетки одной ничьей территории вне стартовой зоны
  let owner;
  const B = {}; // постройки владельца по виду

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
    await database.query('DELETE FROM outbox');
  });

  let nextUser = 9000;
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
  // Сколько у слайма: вещи в сумке, монеты — в казне его рода (GDD §4.4.1).
  const count = async (s, typeKey) => (await items.spendable(database, s.id))[typeKey] || 0;
  async function finishActivity() { clock.advance(HOUR); await scheduler.runOnce(); }
  /** Готовая постройка без стройки (стройка проверена в land.test.js). */
  async function built(kind, cell, houseId) {
    const b = await land.createBuilding(database, { territoryId: cell.territory_id, q: cell.q, r: cell.r, kind, houseId });
    await land.setStatus(database, b.id, 'active', { completedAt: clock.now(), durability: BUILDINGS[kind].durability });
    return land.getBuilding(database, b.id);
  }

  test('своя земля: закладка построек без лимита, на чужой — нельзя', async () => {
    owner = await slimeAt(cells[0]);
    await land.setOwner(database, cells[0].territory_id, owner.house_id, clock.now());
    B.manor = await built('manor', cells[0], owner.house_id);
    const stranger = await slimeAt(cells[1]);
    await expect(database.transaction((db) => landService.startSite(db, stranger, 'storage'))).rejects.toMatchObject({ code: 'not_owner' });

    B.storage = await built('storage', cells[1], owner.house_id);
    B.house_home = await built('house_home', cells[2], owner.house_id);
    owner = await moveTo(owner, cells[3]);
    const site = await database.transaction((db) => landService.startSite(db, owner, 'weaving'));
    expect(site.status).toBe('site');
    owner = await moveTo(owner, cells[4]);
    // Четвёртая постройка кроме усадьбы: лимит снят (GDD §3.9.1).
    const fourth = await database.transaction((db) => landService.startSite(db, owner, 'tavern'));
    await database.transaction((db) => landService.cancelSite(db, fourth, clock.now()));
    await database.transaction((db) => landService.cancelSite(db, site, clock.now()));
  });

  test('склад: положить, взять; пошлина — в казну рода, не на склад (GDD §4.4.1)', async () => {
    owner = await moveTo(owner, cells[1]);
    await give(owner, 'wood', 30);
    const wood = (await items.listInventory(database, owner.id)).find((i) => i.type_key === 'wood');
    await database.transaction((db) => houseService.putToStorage(db, owner, wood.id, 20));
    expect(await count(owner, 'wood')).toBe(10);
    const [stored] = await houseService.listStorage(database, B.storage.id);
    expect(stored).toMatchObject({ type_key: 'wood', quantity: 20 });
    await database.transaction((db) => houseService.takeFromStorage(db, owner, stored.id, 5));
    expect(await count(owner, 'wood')).toBe(15);

    expect(await database.transaction((db) => houseService.income(db, owner.house_id, cells[1].territory_id, 'coin_copper', 3))).toBe('treasury');
    const content = await houseService.listStorage(database, B.storage.id);
    expect(content.find((i) => i.type_key === 'coin_copper')).toBeUndefined();
    expect(await treasury.count(database, owner.house_id, 'coin_copper')).toBe(3);
    expect(content.find((i) => i.type_key === 'wood').quantity).toBe(15);
  });

  test('станция: ткань только в ткацкой; кожевня ускоряет и удешевляет починку, кузница — уже нет (GDD §3.9.9)', async () => {
    await database.query("DELETE FROM buildings WHERE kind = 'house_home'");
    B.weaving = await built('weaving', cells[2], owner.house_id);
    owner = await moveTo(owner, cells[3]);
    await give(owner, 'flax', 4);
    await expect(activity.startCraft(owner.id, 'linen_cloth')).rejects.toMatchObject({ code: 'need_station' });
    owner = await moveTo(owner, cells[2]);
    await activity.startCraft(owner.id, 'linen_cloth');
    await finishActivity();
    expect(await count(owner, 'linen_cloth')).toBe(1);

    // Кузница вместо ткацкой на той же клетке.
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id = $1", [B.weaving.id]);
    B.smithy = await built('smithy', cells[2], owner.house_id);
    await give(owner, 'copper_ingot', 2);
    await give(owner, 'wood', 1);
    await activity.startCraft(owner.id, 'copper_pick');
    expect((await players.getSlime(database, owner.id)).activity.minutes).toBeCloseTo(25);
    await finishActivity();
    const pick = (await items.listInventory(database, owner.id)).find((i) => i.type_key === 'copper_pick');
    await database.query('UPDATE items SET durability = 100, quality = 1 WHERE id = $1', [pick.id]);
    await give(owner, 'coin_copper', 10);
    await activity.startRepair(owner.id, pick.id);
    expect(await count(owner, 'coin_copper')).toBe(3 + 3); // 3 пошлины в казне + 10 − 7, без скидки; монеты — казна (GDD §4.4.1)
    await finishActivity();

    // Кожевня на той же клетке: быстрее, починка дешевле.
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id = $1", [B.smithy.id]);
    const tannery = await built('tannery', cells[2], owner.house_id);
    await give(owner, 'hide', 3);
    await activity.startCraft(owner.id, 'hide_armor');
    expect((await players.getSlime(database, owner.id)).activity.minutes).toBeCloseTo(20 * 0.75);
    await finishActivity();
    await items.addGear(database, owner.id, { typeKey: 'pack_claws', durability: 0, quality: 1 });
    const claws = (await items.listInventory(database, owner.id)).find((i) => i.type_key === 'pack_claws');
    await give(owner, 'hide', 5);
    const before = await count(owner, 'hide');
    await activity.startRepair(owner.id, claws.id);
    expect(before - await count(owner, 'hide')).toBe(4); // 5 × 0.75 → 4
    await finishActivity();
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id = $1", [tannery.id]);
  });

  test('дом рода: убежище и отдых после сна; таверна — комната чужим за монеты владельцу', async () => {
    await database.query("UPDATE buildings SET status = 'ruined' WHERE kind = 'smithy'");
    B.house_home = await built('house_home', cells[2], owner.house_id);
    owner = await moveTo(owner, cells[2]);
    await database.transaction((db) => houseService.settleHome(db, owner, B.house_home.id, clock.now()));
    await database.query('UPDATE slimes SET fatigue = 50 WHERE id = $1', [owner.id]);
    await activity.startSleep(owner.id);
    clock.advance(10 * HOUR);
    await scheduler.runOnce();
    const rested = await players.getSlime(database, owner.id);
    expect(new Date(rested.rested_until).getTime()).toBe(clock.now().getTime() + 4 * HOUR);
    expect(houseService.restMultiplier(rested, clock.now())).toBeCloseTo(1.2);
    const keys = (await database.query("SELECT payload->>'key' AS k FROM outbox")).rows.map((r) => r.k);
    expect(keys).toContain('sleep.done_rested');
    const { rows: [note] } = await database.query("SELECT payload FROM outbox WHERE payload->>'key' = 'sleep.done_rested'");
    expect(note.payload.joke).toMatchObject({ key: 'sleep.jokes_rested' });

    // Таверна вместо дома: чужой снимает комнату.
    await database.query("UPDATE buildings SET status = 'ruined' WHERE kind = 'house_home'");
    B.tavern = await built('tavern', cells[2], owner.house_id);
    const guest = await slimeAt(cells[2]);
    await expect(database.transaction((db) => houseService.rentRoom(db, guest, B.tavern.id, clock.now()))).rejects.toMatchObject({ code: 'no_coins' });
    await give(guest, 'coin_copper', 5);
    const until = await database.transaction((db) => houseService.rentRoom(db, guest, B.tavern.id, clock.now()));
    expect(until.getTime()).toBe(clock.now().getTime() + 24 * HOUR);
    expect(await count(guest, 'coin_copper')).toBe(3);
    expect(await treasury.count(database, owner.house_id, 'coin_copper')).toBe(6 + 2); // в казне 6 после починки + 2 за комнату
    expect(await database.transaction((db) => houseService.sleepsInShelter(db, guest, clock.now()))).toBe(true);
    clock.advance(25 * HOUR);
    expect(await database.transaction((db) => houseService.sleepsInShelter(db, guest, clock.now()))).toBe(false);
  });

  test('усадьба (дом рода объединён с ней): ночлег своим даром, свободные места — странникам за плату, склад на клетке', async () => {
    // Дом рода больше не закладывается.
    const own = await moveTo(owner, cells[3]);
    await expect(database.transaction((db) => landService.startSite(db, own, 'house_home'))).rejects.toMatchObject({ code: 'unknown' });

    // Свои — заселяются бесплатно; в своей усадьбе комнату не снимают.
    owner = await moveTo(owner, cells[0]);
    await database.transaction((db) => houseService.settleHome(db, owner, B.manor.id, clock.now()));
    expect(await houseService.sleepsInShelter(database, owner, clock.now())).toBe(true);
    await expect(database.transaction((db) => houseService.rentRoom(db, owner, B.manor.id, clock.now()))).rejects.toMatchObject({ code: 'no_access' });

    // Странник снимает свободное место; монеты — роду владельца. Мест — 4 на всех.
    await database.query("DELETE FROM items WHERE container_type = 'house_stock' AND type_key = 'coin_copper' AND container_id = $1", [owner.house_id]);
    const guests = [];
    for (let i = 0; i < 3; i++) {
      const g = await slimeAt(cells[0]);
      await give(g, 'coin_copper', 5);
      await database.transaction((db) => houseService.rentRoom(db, g, B.manor.id, clock.now()));
      expect(await count(g, 'coin_copper')).toBe(3);
      guests.push(g);
    }
    expect(await treasury.count(database, owner.house_id, 'coin_copper')).toBe(6); // в казну владельца
    const late = await slimeAt(cells[0]);
    await give(late, 'coin_copper', 5);
    await expect(database.transaction((db) => houseService.rentRoom(db, late, B.manor.id, clock.now()))).rejects.toMatchObject({ code: 'capacity' });

    // Сон в усадьбе — отдых +20 %.
    await database.query('UPDATE slimes SET fatigue = 50 WHERE id = $1', [owner.id]);
    await activity.startSleep(owner.id);
    clock.advance(10 * HOUR);
    await scheduler.runOnce();
    expect(houseService.restMultiplier(await players.getSlime(database, owner.id), clock.now())).toBeCloseTo(1.2);

    // Склад усадьбы — на её клетке (раньше склада рода на территории), 20 видов.
    owner = await moveTo(owner, cells[0]);
    const st = await houseService.storageHere(database, owner);
    expect(st.kind).toBe('manor');
    expect(await houseService.storageSlots(database, st)).toBe(20);
    await give(owner, 'wood', 3);
    const wood = (await items.listInventory(database, owner.id)).find((i) => i.type_key === 'wood');
    await database.transaction((db) => houseService.putToStorage(db, owner, wood.id, 3));
    expect((await houseService.listStorage(database, B.manor.id)).find((i) => i.type_key === 'wood').quantity).toBe(3);
    await database.query('DELETE FROM shelters WHERE building_id = $1', [B.manor.id]);
  });

  test('ферма (GDD §3.9.11): сев руками, поле занято, жатва спелого', async () => {
    await database.query("UPDATE buildings SET status = 'ruined' WHERE kind = 'tavern'");
    clock.set(SPRING);
    B.farm = await built('farm', cells[2], owner.house_id);
    owner = await moveTo(owner, cells[2]);
    await database.query("DELETE FROM items WHERE container_type = 'slime' AND container_id = $1", [owner.id]); // сумка — под урожай
    await give(owner, 'wild_grain', 7);
    await expect(activity.startFarm(owner.id, B.farm.id, 'sow')).rejects.toMatchObject({ code: 'no_seed' });
    await give(owner, 'wild_grain', 3);
    await activity.startFarm(owner.id, B.farm.id, 'sow');
    await finishActivity();
    expect(await count(owner, 'wild_grain')).toBe(2);
    await expect(activity.startFarm(owner.id, B.farm.id, 'sow')).rejects.toMatchObject({ code: 'field_busy' });
    await expect(activity.startFarm(owner.id, B.farm.id, 'harvest')).rejects.toMatchObject({ code: 'not_ripe' });
    clock.advance(60 * 60 * 60 * 1000);
    await database.query('UPDATE slimes SET fatigue = 0 WHERE id = $1', [owner.id]);
    await activity.startFarm(owner.id, B.farm.id, 'harvest');
    await finishActivity();
    expect(await count(owner, 'wheat')).toBeGreaterThan(20);
    await expect(activity.startFarm(owner.id, B.farm.id, 'harvest')).rejects.toMatchObject({ code: 'field_empty' });
    expect((await items.getSkill(database, owner.id, 'farming')).practice).toBeGreaterThan(0);
    clock.set(AUTUMN);
  });

  test('содержание: со склада; не хватило — запустение; усадьба разрушена — земля ничья', async () => {
    await database.query("DELETE FROM items WHERE container_type = 'storage'");
    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('wood', 20, 'storage', $1)", [B.storage.id]);
    // Действуют: усадьба (10), склад (5), ферма (5) = 20 дерева.
    expect(await database.transaction((db) => houseService.collectUpkeep(db, clock.now()))).toEqual({ paid: 3, neglected: 0, ruined: 0 });
    expect(await database.transaction((db) => houseService.collectUpkeep(db, clock.now()))).toEqual({ paid: 0, neglected: 3, ruined: 0 });
    expect((await land.getBuilding(database, B.manor.id)).durability).toBe(375);
    for (let i = 0; i < 3; i++) await database.transaction((db) => houseService.collectUpkeep(db, clock.now()));
    expect((await land.getBuilding(database, B.manor.id)).status).toBe('ruined');
    expect((await land.getTerritory(database, cells[0].territory_id)).owner_house_id).toBeNull();
  });

  test('экраны: закладка, постройка, склад в 🎒, убежище в 🟢', async () => {
    const s = await slimeAt(cells[5]);
    await land.setOwner(database, cells[5].territory_id, s.house_id, clock.now());
    await database.query("UPDATE buildings SET status = 'ruined' WHERE status <> 'ruined'");
    const st = await built('storage', cells[5], s.house_id);
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const combat = createCombatService({ database, clock, rng: zeroRng });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLifeHandlers(bot, { database, activity, combat, ...screen });
    registerLandHandlers(bot, { database, activity, ...screen });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    const ctx = createCtx(s.userId);

    await bot.sendCallback(ctx, 'l:open');
    expect(buttons(ctx.out.edits[0].extra)).toContain(`h:bd:${st.id}`);
    await bot.sendCallback(ctx, `h:bd:${st.id}`);
    expect(ctx.out.edits[1].text).toContain('<b>Склад</b>'); // «Склад рода» переименован в «Склад» (коммит «казна»)
    expect(buttons(ctx.out.edits[1].extra)).toContain(`h:st:${st.id}`);
    await bot.sendCallback(ctx, 'm:items');
    expect(buttons(ctx.out.edits[2].extra)).toContain(`h:st:${st.id}`);
    await give(s, 'berries', 3);
    await bot.sendCallback(ctx, 'h:pt'); // регрессия: старая кнопка без id — главный склад
    const berries = (await items.listInventory(database, s.id)).find((i) => i.type_key === 'berries');
    await bot.sendCallback(ctx, `h:p:${berries.id}:all`);
    expect(ctx.out.edits[ctx.out.edits.length - 1].text).toContain('🫐 Ягоды 🔵 ×3'); // эмодзи предмета и кружок качества
    await bot.sendCallback(ctx, 'm:slime');
    expect(ctx.out.edits[ctx.out.edits.length - 1].text).toContain('Убежища нет');

    const s2 = await moveTo(s, cells[6]);
    await bot.sendCallback(ctx, 'l:open');
    expect(buttons(ctx.out.edits[ctx.out.edits.length - 1].extra)).toContain('l:nk');
    await bot.sendCallback(ctx, 'l:nk'); // сначала — вид постройки (GDD §8.3, 2027-01-02)
    const picker = ctx.out.edits[ctx.out.edits.length - 1];
    expect(picker.text).toContain('Выбери вид постройки');
    expect(buttons(picker.extra)).toEqual(expect.arrayContaining(['l:ng:process', 'l:ng:farm']));
    await bot.sendCallback(ctx, 'l:ng:process');
    let list = ctx.out.edits[ctx.out.edits.length - 1].text;
    expect(buttons(ctx.out.edits[ctx.out.edits.length - 1].extra)).toContain('l:nk'); // «◀️ Другой вид»
    await bot.sendCallback(ctx, 'l:ng:farm');
    list += ctx.out.edits[ctx.out.edits.length - 1].text;
    expect(list).toContain('Ткацкая');
    expect(list).toContain('Монетный двор'); // с 2026-12-26 (GDD §3.9.9)
    expect(list).not.toContain('Дом рода'); // объединён с усадьбой
    await bot.sendCallback(ctx, 'l:new:coop');
    expect((await land.buildingAt(database, s2.q, s2.r)).kind).toBe('coop');

    // Экран усадьбы: владельцу — заселиться, склад и цена мест; страннику — снять место.
    const manor = await built('manor', cells[4], s.house_id);
    await moveTo(s, cells[4]);
    await bot.sendCallback(ctx, `h:bd:${manor.id}`);
    const mine = ctx.out.edits.at(-1);
    expect(mine.text).toContain('Свободные места — странникам');
    expect(buttons(mine.extra)).toEqual(expect.arrayContaining([`h:sh:${manor.id}`, `h:st:${manor.id}`, `h:tp:${manor.id}`]));
    expect(buttons(mine.extra)).not.toContain(`h:rent:${manor.id}`);
    await bot.sendCallback(ctx, `h:st:${manor.id}`);
    expect(ctx.out.edits.at(-1).text).toContain('Склад усадьбы');
    // Со склада: «Назад» — в 🎒 Вещи, как раньше; «🏠 Усадьба» — в карточку усадьбы (пожелание игрока 2026-12-14).
    const stKb = buttons(ctx.out.edits.at(-1).extra);
    expect(stKb).toEqual(expect.arrayContaining(['m:items', `h:bd:${manor.id}`]));
    expect(stKb.indexOf('m:items')).toBeLessThan(stKb.indexOf(`h:bd:${manor.id}`));
    expect(JSON.stringify(ctx.out.edits.at(-1).extra)).toContain('🏠 Усадьба');
    await bot.sendCallback(ctx, `h:bd:${manor.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain(`h:st:${manor.id}`);
    const guest = await slimeAt(cells[4]);
    const gctx = createCtx(guest.userId);
    await bot.sendCallback(gctx, `h:bd:${manor.id}`);
    const theirs = buttons(gctx.out.edits.at(-1).extra);
    expect(theirs).toContain(`h:rent:${manor.id}`);
    expect(theirs).not.toContain(`h:sh:${manor.id}`);
  });

  test('шалаш на клетке усадьбы: в 🎒 кнопка каждого склада, кладут и берут из выбранного (замечание владельца 2026-12-12)', async () => {
    const s = await slimeAt(cells[5]);
    await land.setOwner(database, cells[5].territory_id, s.house_id, clock.now());
    await database.query("UPDATE buildings SET status = 'ruined' WHERE status <> 'ruined'");
    const manor = await built('manor', cells[5], s.house_id);
    const hut = await built('hut', cells[5], s.house_id);
    const st = await built('storage', cells[6], s.house_id);
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const combat = createCombatService({ database, clock, rng: zeroRng });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLifeHandlers(bot, { database, activity, combat, ...screen });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    const ctx = createCtx(s.userId);

    await bot.sendCallback(ctx, 'm:items');
    let out = ctx.out.edits.at(-1);
    expect(buttons(out.extra)).toEqual(expect.arrayContaining([`h:st:${hut.id}`, `h:st:${manor.id}`, `h:st:${st.id}`]));
    expect(JSON.stringify(out.extra)).toContain('Склад усадьбы');
    expect(JSON.stringify(out.extra)).toContain('Склад шалаша');

    // Кладём в усадьбу — ложится в неё, а не в шалаш.
    await give(s, 'berries', 3);
    await bot.sendCallback(ctx, `h:st:${manor.id}`);
    expect(ctx.out.edits.at(-1).text).toContain('Склад усадьбы');
    await bot.sendCallback(ctx, `h:pt:${manor.id}`);
    const berries = (await items.listInventory(database, s.id)).find((i) => i.type_key === 'berries');
    await bot.sendCallback(ctx, `h:p:${berries.id}:all:${manor.id}`);
    out = ctx.out.edits.at(-1);
    expect(out.text).toContain('Склад усадьбы');
    expect(out.text).toContain('×3');
    const inManor = await houseService.listStorage(database, manor.id);
    expect(inManor.map((i) => i.type_key)).toEqual(['berries']);
    expect(await houseService.listStorage(database, hut.id)).toHaveLength(0);
    // Берём из усадьбы.
    await bot.sendCallback(ctx, `h:tk:${inManor[0].id}:1:${manor.id}`);
    expect(await count(s, 'berries')).toBe(1);
    // Чужой id (склад на другой клетке) отсюда недоступен.
    expect(await houseService.storageHere(database, s, st.id + 1000)).toBeNull();
    // Регрессия: без id — главный склад клетки, шалаш (его берёт и АФК).
    expect(Number((await houseService.storageHere(database, s)).id)).toBe(Number(hut.id));
  });

  test('склад: «✏️ Сколько?» — взять и положить число текстом (пожелание игрока 2026-12-12)', async () => {
    const s = await slimeAt(cells[5]);
    await land.setOwner(database, cells[5].territory_id, s.house_id, clock.now());
    await database.query("UPDATE buildings SET status = 'ruined' WHERE status <> 'ruined'");
    const st = await built('storage', cells[5], s.house_id);
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const combat = createCombatService({ database, clock, rng: zeroRng });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLifeHandlers(bot, { database, activity, combat, ...screen });
    registerLandHandlers(bot, { database, activity, ...screen });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    const ctx = createCtx(s.userId);

    await give(s, 'clay', 20);
    await bot.sendCallback(ctx, `h:pt:${st.id}`);
    const clay = (await items.listInventory(database, s.id)).find((i) => i.type_key === 'clay');
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain(`h:pn:${clay.id}:${st.id}`);
    expect(ctx.out.edits.at(-1).extra.reply_markup.inline_keyboard.flat().map((b) => b.text)).toEqual(expect.arrayContaining([expect.stringMatching(/^(\S+ )?×20 .*Глина/), '✏️']));
    await bot.sendCallback(ctx, `h:pn:${clay.id}:${st.id}`);
    expect(ctx.out.replies.at(-1).text).toContain('Сколько положить');
    expect(ctx.out.replies.at(-1).text).toContain('×20');
    await bot.sendText(ctx, 'много');
    expect(ctx.out.replies.at(-1).text).toContain('целое число');
    await bot.sendText(ctx, '15');
    expect(ctx.out.replies.at(-1).text).toContain('Положено на склад');
    expect(ctx.out.replies.at(-1).text).toContain('×15');
    expect(buttons(ctx.out.replies.at(-1).extra)).toContain(`h:st:${st.id}`);
    expect(await count(s, 'clay')).toBe(5);

    // Взять 6 из 15; кнопки ×1 и «всё» остаются (регрессия).
    await bot.sendCallback(ctx, `h:st:${st.id}`);
    const [stack] = await houseService.listStorage(database, st.id);
    const kb = buttons(ctx.out.edits.at(-1).extra);
    expect(kb).toEqual(expect.arrayContaining([`h:tk:${stack.id}:1:${st.id}`, `h:tk:${stack.id}:all:${st.id}`, `h:tn:${stack.id}:${st.id}`]));
    // Подписи: число в начале, название в конце, ввод числа — «✏️» (пожелание игрока 2026-12-20).
    const labels = ctx.out.edits.at(-1).extra.reply_markup.inline_keyboard.flat().map((b) => b.text);
    expect(labels).toEqual(expect.arrayContaining([expect.stringMatching(/^(\S+ )?×1 .*Глина/), expect.stringMatching(/^(\S+ )?×15 .*Глина/), '✏️']));
    await bot.sendCallback(ctx, `h:tn:${stack.id}:${st.id}`);
    expect(ctx.out.replies.at(-1).text).toContain('Сколько взять');
    await bot.sendText(ctx, '6');
    expect(ctx.out.replies.at(-1).text).toContain('Взято со склада');
    expect(ctx.out.replies.at(-1).text).toContain('×6');
    expect(await count(s, 'clay')).toBe(11);
    // Ожидание снято: следующий текст складу не достаётся.
    const before = ctx.out.replies.length;
    await bot.sendText(ctx, '5');
    expect(ctx.out.replies.length).toBe(before);
    expect(await count(s, 'clay')).toBe(11);

    // Больше, чем в стопке, — вся стопка; в ответе — сколько вышло.
    const [rest] = await houseService.listStorage(database, st.id);
    await bot.sendCallback(ctx, `h:tn:${rest.id}:${st.id}`);
    await bot.sendText(ctx, '999');
    expect(ctx.out.replies.at(-1).text).toContain('×9');
    expect(await count(s, 'clay')).toBe(20);
    expect(await houseService.listStorage(database, st.id)).toHaveLength(0);

    // Устаревшая кнопка (стопки уже нет) — алерт и экран склада, ввод не ждём.
    await bot.sendCallback(ctx, `h:tn:${rest.id}:${st.id}`);
    expect(ctx.out.answers.at(-1)).toMatchObject({ show_alert: true });
    const n = ctx.out.replies.length;
    await bot.sendText(ctx, '3');
    expect(ctx.out.replies.length).toBe(n);
  });

  test('склад усадьбы: много стопок — по страницам, кнопки действий на месте (баг игрока 2026-12-16)', async () => {
    const s = await slimeAt(cells[6]);
    await land.setOwner(database, cells[6].territory_id, s.house_id, clock.now());
    await database.query("UPDATE buildings SET status = 'ruined' WHERE status <> 'ruined'");
    const manor = await built('manor', cells[6], s.house_id);
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const combat = createCombatService({ database, clock, rng: zeroRng });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLifeHandlers(bot, { database, activity, combat, ...screen });
    registerLandHandlers(bot, { database, activity, ...screen });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    const ctx = createCtx(s.userId);

    // 10 видов × 4 качества = 40 стопок: раньше 120 кнопок, низ экрана обрезался.
    const kinds = ['wood', 'stone', 'clay', 'herbs', 'berries', 'meat', 'mushrooms', 'reed', 'flax', 'wild_grain'];
    for (const k of kinds) {
      for (const q of [1, 2, 3, 4]) {
        await database.query("INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ($1, 5, $2, 'storage', $3)", [k, q, manor.id]);
      }
    }
    // Порядок экрана: категория → название → качество (GDD §3.13.2).
    const all = sortItems(await houseService.listStorage(database, manor.id), (k) => ctx.t(`item.${k}`));
    expect(all).toHaveLength(40);

    await bot.sendCallback(ctx, `h:st:${manor.id}`);
    let out = ctx.out.edits.at(-1);
    let kb = buttons(out.extra);
    expect(kb.length).toBeLessThanOrEqual(100);
    expect(kb).toEqual(expect.arrayContaining([`h:pt:${manor.id}`, 'm:items', `h:bd:${manor.id}`, `h:st:${manor.id}:1`]));
    expect(kb).not.toContain(`h:st:${manor.id}:0`);
    expect(out.text).toContain('страница 1 из 2');
    expect(out.text).toContain('Стопок: 40');
    // Регрессия: на первой странице кнопки без хвоста страницы.
    expect(kb).toContain(`h:tk:${all[0].id}:1:${manor.id}`);
    expect(kb).toContain(`h:tk:${all[29].id}:1:${manor.id}`); // 30 стопок на странице
    expect(kb).not.toContain(`h:tk:${all[30].id}:1:${manor.id}`);

    // Вторая страница: свои стопки, листание в обе стороны, «взять» остаётся на ней.
    await bot.sendCallback(ctx, `h:st:${manor.id}:1`);
    kb = buttons(ctx.out.edits.at(-1).extra);
    expect(kb).toEqual(expect.arrayContaining([`h:st:${manor.id}`, `h:tk:${all[30].id}:1:${manor.id}:1`, `h:pt:${manor.id}`]));
    expect(kb).not.toContain(`h:st:${manor.id}:2`); // последняя страница — без «▶️»
    await bot.sendCallback(ctx, `h:tk:${all[30].id}:1:${manor.id}:1`);
    out = ctx.out.edits.at(-1);
    expect(out.text).toContain('страница 2 из 2');
    expect(await count(s, all[30].type_key)).toBe(1);

    // «✏️ Сколько?» со второй страницы — «📦 К складу» ведёт обратно на неё.
    await bot.sendCallback(ctx, `h:tn:${all[31].id}:${manor.id}:1`);
    await bot.sendText(ctx, '2');
    expect(buttons(ctx.out.replies.at(-1).extra)).toContain(`h:st:${manor.id}:1`);

    // Страница за краем (стопки разобрали) — последняя.
    await bot.sendCallback(ctx, `h:st:${manor.id}:99`);
    expect(ctx.out.edits.at(-1).text).toContain('страница 2 из 2');
    expect(buttons(ctx.out.edits.at(-1).extra)).not.toContain(`h:st:${manor.id}:2`);
  });

  test('склад: не влезает в сумку — берётся сколько влезет (пожелание игрока 2026-12-13)', async () => {
    const s = await slimeAt(cells[5]);
    await land.setOwner(database, cells[5].territory_id, s.house_id, clock.now());
    await database.query("UPDATE buildings SET status = 'ruined' WHERE status <> 'ruined'");
    const st = await built('storage', cells[5], s.house_id);
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const combat = createCombatService({ database, clock, rng: zeroRng });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLifeHandlers(bot, { database, activity, combat, ...screen });
    registerLandHandlers(bot, { database, activity, ...screen });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    const ctx = createCtx(s.userId);

    // На складе 25 камня (3 кг), в сумке 1 глина: влезает 9 камней (29 кг).
    await houseService.income(database, s.house_id, cells[5].territory_id, 'stone', 25);
    await give(s, 'clay', 1);
    const [stone] = await houseService.listStorage(database, st.id);
    await bot.sendCallback(ctx, `h:tk:${stone.id}:all:${st.id}`);
    expect(ctx.out.answers.at(-1)).toContain('влезло только');
    expect(ctx.out.answers.at(-1)).toContain('×9 из 25');
    expect(await count(s, 'stone')).toBe(9);
    expect(await count(s, 'clay')).toBe(1);
    const [left] = await houseService.listStorage(database, st.id);
    expect(Number(left.quantity)).toBe(16);

    // Совсем некуда — отказ, как раньше (регрессия), со склада ничего не ушло.
    await bot.sendCallback(ctx, `h:tk:${left.id}:1:${st.id}`);
    expect(ctx.out.answers.at(-1)).toMatchObject({ show_alert: true, text: 'В сумке не хватит места.' });
    expect(await count(s, 'stone')).toBe(9);

    // Влезает целиком — всплывашки нет (регрессия): глину кладём и берём обратно.
    const [clay] = (await items.listInventory(database, s.id)).filter((i) => i.type_key === 'clay');
    await database.transaction((db) => houseService.putToStorage(db, s, clay.id, 1, st.id));
    const clayStack = (await houseService.listStorage(database, st.id)).find((i) => i.type_key === 'clay');
    await bot.sendCallback(ctx, `h:tk:${clayStack.id}:all:${st.id}`);
    expect(ctx.out.answers.at(-1)).toBeUndefined();
    expect(await count(s, 'clay')).toBe(1);

    // Числом текстом: выбросили 3 камня — просим 10, приходит 3 и сказано, сколько просили.
    const [bagStone] = (await items.listInventory(database, s.id)).filter((i) => i.type_key === 'stone');
    await database.transaction((db) => houseService.dropItem(db, s, bagStone.id, 3));
    await bot.sendCallback(ctx, `h:tn:${left.id}:${st.id}`);
    await bot.sendText(ctx, '10');
    expect(ctx.out.replies.at(-1).text).toContain('×3 из 10');
    expect(await count(s, 'stone')).toBe(9);
    // Сумка полна — тот же отказ и текстом (регрессия).
    await bot.sendCallback(ctx, `h:tn:${left.id}:${st.id}`);
    await bot.sendText(ctx, '50');
    expect(ctx.out.replies.at(-1).text).toContain('В сумке не хватит места');
  });

  test('шалаш (GDD §3.9.4): клетку не занимает; через 7 дней сносится сам — склад на склад рода, одно сообщение', async () => {
    const { LAND } = require('../../src/constants/buildings');
    const s = await slimeAt(cells[5]);
    await land.setOwner(database, cells[5].territory_id, s.house_id, clock.now());
    await database.query("UPDATE buildings SET status = 'ruined' WHERE status <> 'ruined'");
    const st = await built('storage', cells[5], s.house_id);
    // Шалаш на клетке склада — можно; и постройка на клетке шалаша — можно.
    const onStorage = await database.transaction((db) => landService.startSite(db, { ...s, q: cells[5].q, r: cells[5].r }, 'hut'));
    expect(onStorage.kind).toBe('hut');
    await database.query('DELETE FROM buildings WHERE id = $1', [onStorage.id]);
    const hut = await built('hut', cells[6], s.house_id);
    const s6 = await moveTo(s, cells[6]);
    const smithy = await database.transaction((db) => landService.startSite(db, s6, 'smithy'));
    expect(smithy.kind).toBe('smithy');

    // В шалаше — вещи и жилец; через неделю он разваливается.
    await database.query("INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ('herbs', 7, 1, 'storage', $1)", [hut.id]);
    await database.transaction((db) => houseService.settleHome(db, s6, hut.id, clock.now()));
    clock.advance((LAND.hutDays - 1) * 24 * HOUR);
    expect(await database.transaction((db) => houseService.expireHuts(db, clock.now()))).toBe(0);
    await database.query('DELETE FROM outbox');
    // Проверка земли идёт раз в 6 ч — несколько кругов, сообщение одно.
    for (let i = 0; i < 6; i++) {
      clock.advance(6 * HOUR);
      await database.transaction((db) => houseService.expireHuts(db, clock.now()));
    }
    expect((await land.getBuilding(database, hut.id)).status).toBe('ruined');
    expect(await houseService.shelterOf(database, s.id)).toBeNull();
    const moved = (await houseService.listStorage(database, st.id)).find((i) => i.type_key === 'herbs');
    expect(moved).toMatchObject({ quantity: 7, quality: 1 }); // качество сохранилось
    const { rows: msgs } = await database.query("SELECT payload FROM outbox WHERE payload->>'key' LIKE 'house.hut_expired%'");
    expect(msgs).toHaveLength(1);
    expect(msgs[0].payload).toMatchObject({ key: 'house.hut_expired_moved', lists: { moved: [{ typeKey: 'herbs', quantity: 7 }] } });
    const { renderMessage } = require('../../src/worker/sender');
    expect(renderMessage(msgs[0].payload, 'ru')).toContain('развалился');
  });
  test('миграция 0037: ресурсы из запаса рода — выбранному слайму (монеты и вдохновение остаются)', async () => {
    const fs = require('fs');
    const path = require('path');
    const s = await slimeAt(cells[0]);
    await database.query("UPDATE users SET selected_slime_id = $1 WHERE user_id = $2", [s.id, s.userId]);
    await database.query(`INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES
      ('stone', 4, 1, 'house_stock', $1), ('coin_copper', 3, 3, 'house_stock', $1)`, [s.house_id]);
    await items.addToInventory(database, s.id, { typeKey: 'stone', quantity: 2, quality: 1 });
    await database.query(fs.readFileSync(path.join(__dirname, '../../sql/migrations/0037_stock_to_slimes.sql'), 'utf8'));
    const stone = (await items.listInventory(database, s.id)).filter((i) => i.type_key === 'stone');
    expect(stone).toEqual([expect.objectContaining({ quantity: 6, quality: 1 })]); // слилось в одну стопку
    const { rows } = await database.query("SELECT type_key, quantity FROM items WHERE container_type = 'house_stock' AND container_id = $1", [s.house_id]);
    expect(rows).toEqual([{ type_key: 'coin_copper', quantity: 3 }]);
  });

  test('склады — любые свои (GDD §4.4.2): без склада вещь — слайму сверх сумки; шалаш принимает доход; монеты и вещи списываются вместе', async () => {
    const s = await slimeAt(cells[3]);
    const terr = cells[3].territory_id;
    // Складов нет — доход вещью уходит выбранному (первому) слайму рода.
    expect(await database.transaction((db) => houseService.income(db, s.house_id, terr, 'wood', 4))).toBe('bag');
    expect(await count(s, 'wood')).toBe(4);
    // Свой шалаш на территории — теперь доход туда (раньше годилась только постройка «Склад»).
    const hut = await built('hut', cells[3], s.house_id);
    expect(await database.transaction((db) => houseService.income(db, s.house_id, terr, 'wood', 3))).toBe('storage');
    expect((await houseService.listStorage(database, hut.id)).find((i) => i.type_key === 'wood').quantity).toBe(3);
    // Списать вещь со склада и монету из казны — вместе: нет монеты — не списано ничего.
    expect(await database.transaction((db) => houseService.takeFromStorages(db, s.house_id, terr, { wood: 2, coin_copper: 1 }))).toBe(false);
    expect((await houseService.listStorage(database, hut.id)).find((i) => i.type_key === 'wood').quantity).toBe(3);
    await treasury.add(database, s.house_id, 'coin_copper', 1);
    expect(await database.transaction((db) => houseService.takeFromStorages(db, s.house_id, terr, { wood: 2, coin_copper: 1 }))).toBe(true);
    expect((await houseService.listStorage(database, hut.id)).find((i) => i.type_key === 'wood').quantity).toBe(1);
    expect(await treasury.count(database, s.house_id, 'coin_copper')).toBe(0);
    // Монету на склад не положить.
    await database.query("INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ('coin_copper', 2, 3, 'slime', $1)", [s.id]);
    const coin = (await items.listInventory(database, s.id)).find((i) => i.type_key === 'coin_copper');
    await expect(database.transaction(async (db) => houseService.putToStorage(db, await players.getSlime(db, s.id), coin.id, 2))).rejects.toMatchObject({ code: 'no_item' });
    await database.query('DELETE FROM items WHERE id = $1', [coin.id]);
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id = $1", [hut.id]);
  });

  test('миграция 0054: монеты из сумки и со склада — в казну рода; прочее из казны — выбранному слайму (GDD §4.4.3)', async () => {
    const fs = require('fs');
    const path = require('path');
    const s = await slimeAt(cells[1]);
    await database.query('UPDATE users SET selected_slime_id = $1 WHERE user_id = $2', [s.id, s.userId]);
    const st = await built('storage', cells[1], s.house_id);
    // Монеты «по-старому» — прямыми строками (addToInventory уже кладёт их в казну).
    await database.query("INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ('coin_copper', 5, 3, 'slime', $1)", [s.id]);
    await database.query("INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ('coin_copper', 7, 3, 'storage', $1)", [st.id]);
    await database.query("INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ('coin_copper', 2, 3, 'house_stock', $1), ('wood', 4, 3, 'house_stock', $1)", [s.house_id]);
    await database.query(fs.readFileSync(path.join(__dirname, '../../sql/migrations/0054_coins_to_treasury.sql'), 'utf8'));
    expect(await treasury.count(database, s.house_id, 'coin_copper')).toBe(2 + 5 + 7);
    const { rows: left } = await database.query("SELECT container_type FROM items WHERE type_key = 'coin_copper' AND container_type IN ('slime', 'storage') AND container_id = ANY($1::bigint[])", [[s.id, st.id]]);
    expect(left).toEqual([]);
    expect((await items.listInventory(database, s.id)).find((i) => i.type_key === 'wood')).toMatchObject({ quantity: 4 });
    const { rows } = await database.query("SELECT type_key FROM items WHERE container_type = 'house_stock' AND container_id = $1", [s.house_id]);
    expect(rows).toEqual([{ type_key: 'coin_copper' }]);
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id = $1", [st.id]);
  });

  test('миграция 0046: оловянная руда — медной 1:1 (сумка, запас рода, стройка, сценарий, занятие); запас и босс олова убраны', async () => {
    const fs = require('fs');
    const path = require('path');
    // Свободная клетка территории (другие тесты строят на cells[…]).
    const busy = (await database.query("SELECT q, r FROM buildings WHERE status NOT IN ('ruined', 'cancelled')")).rows;
    const cell = cells.find((c) => !busy.some((b) => b.q === c.q && b.r === c.r));
    const s = await slimeAt(cell);
    const terr = cell.territory_id;
    await database.query("DELETE FROM items WHERE container_type = 'house_stock' AND container_id = $1", [s.house_id]);
    await items.addToInventory(database, s.id, { typeKey: 'copper_ore', quantity: 2, quality: 1 });
    await items.addToInventory(database, s.id, { typeKey: 'tin_ore', quantity: 3, quality: 1 });
    await database.query(`INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES
      ('tin_ore', 2, 3, 'house_stock', $1), ('copper_ore', 1, 3, 'house_stock', $1)`, [s.house_id]);
    const site = await land.createBuilding(database, { kind: 'storage', territoryId: terr, houseId: s.house_id, q: cell.q, r: cell.r });
    await database.query(`INSERT INTO site_contributions (building_id, slime_id, type_key, quantity) VALUES
      ($1, $2, 'tin_ore', 4), ($1, $2, 'copper_ore', 1)`, [site.id, s.id]);
    await database.query(`UPDATE slimes SET behavior = $2::jsonb, activity = $3::jsonb WHERE id = $1`, [s.id,
      JSON.stringify({ scenarios: [{ id: 1, steps: [{ type: 'gather', resource: 'tin_ore' }] }] }),
      JSON.stringify({ type: 'gather', resource: 'tin_ore', started_at: new Date().toISOString(), minutes: 15 })]);
    await database.query(`INSERT INTO territory_reserves (territory_id, resource, amount, max) VALUES ($1, 'tin_ore', 0, 30), ($1, 'stone', 5, 30)
      ON CONFLICT (territory_id, resource) DO UPDATE SET amount = EXCLUDED.amount`, [terr]);
    const { rows: [boss] } = await database.query(`INSERT INTO raid_bosses (territory_id, resource, boss_key, hp, max_hp)
      VALUES ($1, 'tin_ore', 'ore_golem', 100, 250) RETURNING id`, [terr]);

    await database.query(fs.readFileSync(path.join(__dirname, '../../sql/migrations/0046_no_tin_ore.sql'), 'utf8'));

    const inv = (await items.listInventory(database, s.id)).filter((i) => /ore/.test(i.type_key));
    expect(inv).toEqual([expect.objectContaining({ type_key: 'copper_ore', quantity: 5, quality: 1 })]);
    const { rows: stock } = await database.query("SELECT type_key, quantity FROM items WHERE container_type = 'house_stock' AND container_id = $1", [s.house_id]);
    expect(stock).toEqual([{ type_key: 'copper_ore', quantity: 3 }]);
    const { rows: contrib } = await database.query('SELECT type_key, quantity FROM site_contributions WHERE building_id = $1', [site.id]);
    expect(contrib).toEqual([{ type_key: 'copper_ore', quantity: 5 }]);
    const after = await players.getSlime(database, s.id);
    expect(after.behavior.scenarios[0].steps[0].resource).toBe('copper_ore');
    expect(after.activity.resource).toBe('copper_ore');
    const { rows: res } = await database.query('SELECT resource FROM territory_reserves WHERE territory_id = $1 ORDER BY resource', [terr]);
    expect(res.map((r) => r.resource)).not.toContain('tin_ore');
    expect(res.map((r) => r.resource)).toContain('stone');
    const { rows: [b] } = await database.query('SELECT defeated_at FROM raid_bosses WHERE id = $1', [boss.id]);
    expect(b.defeated_at).not.toBeNull();
    const { rows: left } = await database.query("SELECT count(*)::int AS n FROM items WHERE type_key = 'tin_ore'");
    expect(left[0].n).toBe(0);
    await database.query('UPDATE slimes SET activity = NULL WHERE id = $1', [s.id]);
  });

  test('миграция 0047: бронзовый меч → медный (надетый, прочность та же), «Бронзовое литьё» → «Медное литьё», журнал и летопись', async () => {
    const fs = require('fs');
    const path = require('path');
    const s = await slimeAt(cells[0]);
    const { rows: [sword] } = await database.query(`INSERT INTO items (type_key, quantity, durability, container_type, container_id, equipped_slot)
      VALUES ('bronze_sword', 1, 77, 'slime', $1, 'weapon') RETURNING id`, [s.id]);
    await database.query("INSERT INTO realm_knowledge (ruler_house_id, knowledge) VALUES ($1, 'bronze_casting')", [s.house_id]);
    await database.query(`INSERT INTO journal_entries (house_id, slime_id, type, params) VALUES ($1, $2, 'craft.done', '{"item": "bronze_sword"}')`, [s.house_id, s.id]);
    await database.query("DELETE FROM world_firsts WHERE key IN ('craft:bronze_sword', 'craft:copper_sword')");
    await database.query("INSERT INTO world_firsts (key, slime_id) VALUES ('craft:bronze_sword', $1)", [s.id]);
    await database.query(`UPDATE slimes SET activity = '{"type":"craft","recipe":"bronze_sword","started_at":"2026-12-12T00:00:00Z","minutes":30}' WHERE id = $1`, [s.id]);

    await database.query(fs.readFileSync(path.join(__dirname, '../../sql/migrations/0047_copper_sword.sql'), 'utf8'));

    const { rows: [it] } = await database.query('SELECT type_key, durability::int AS durability, equipped_slot FROM items WHERE id = $1', [sword.id]);
    expect(it).toEqual({ type_key: 'copper_sword', durability: 77, equipped_slot: 'weapon' });
    const { rows: kn } = await database.query('SELECT knowledge FROM realm_knowledge WHERE ruler_house_id = $1', [s.house_id]);
    expect(kn.map((k) => k.knowledge)).toEqual(['copper_casting']);
    const { rows: [j] } = await database.query("SELECT params FROM journal_entries WHERE slime_id = $1 AND type = 'craft.done'", [s.id]);
    expect(j.params.item).toBe('copper_sword');
    const { rows: wf } = await database.query("SELECT key, slime_id FROM world_firsts WHERE key LIKE 'craft:%_sword'");
    expect(wf).toEqual([{ key: 'craft:copper_sword', slime_id: s.id }]);
    expect((await players.getSlime(database, s.id)).activity.recipe).toBe('copper_sword');
    const { rows: left } = await database.query("SELECT count(*)::int AS n FROM items WHERE type_key = 'bronze_sword'");
    expect(left[0].n).toBe(0);
    await database.query('UPDATE slimes SET activity = NULL WHERE id = $1', [s.id]);
    await database.query('DELETE FROM realm_knowledge WHERE ruler_house_id = $1', [s.house_id]);
  });
  test('стопка без подписи (баг «не стакается», GDD §3.13.3): еда разных поваров — одна стопка в сумке, на складе и в изделиях работника; снаряжение — поштучно с подписью', async () => {
    const jobService = require('../../src/services/jobService');
    const cook = await slimeAt(cells[1]);
    const other = await slimeAt(cells[1]);
    const rows = async (container, id, typeKey) => (await database.query(
      'SELECT quantity::int AS quantity, rarity, maker_slime_id FROM items WHERE container_type = $1 AND container_id = $2 AND type_key = $3 ORDER BY id',
      [container, id, typeKey])).rows;
    // Сумка: сварил сам (с классом), сварил другой, выдано без подписи — одна стопка того же качества.
    await items.addToInventory(database, cook.id, { typeKey: 'fried_meat', quantity: 4, quality: 2, rarity: 2, makerSlimeId: cook.id, makerName: 'A' });
    await items.addToInventory(database, cook.id, { typeKey: 'fried_meat', quantity: 3, quality: 2, makerSlimeId: other.id, makerName: 'B' });
    await items.addToInventory(database, cook.id, { typeKey: 'fried_meat', quantity: 1, quality: 2 });
    await items.addToInventory(database, cook.id, { typeKey: 'fried_meat', quantity: 2, quality: 1 }); // другое качество — своя строка
    expect(await rows('slime', cook.id, 'fried_meat')).toEqual([
      { quantity: 8, rarity: 1, maker_slime_id: null }, { quantity: 2, rarity: 1, maker_slime_id: null }
    ]);
    // Изделия работника на склад рода: еда — в стопку, снаряжение — поштучно с подписью.
    const { rows: busy } = await database.query("SELECT q, r FROM buildings WHERE status NOT IN ('ruined', 'cancelled')");
    const free = cells.find((c) => !busy.some((b) => b.q === c.q && b.r === c.r));
    const st = await built('storage', free, cook.house_id);
    for (const maker of [cook, other]) {
      await jobService.deposit(database, cook.house_id, free.territory_id, { typeKey: 'fried_meat', quantity: 2, quality: 2, rarity: 2, makerSlimeId: maker.id, makerName: 'M' });
      await jobService.deposit(database, cook.house_id, free.territory_id, { typeKey: 'stone_axe', quality: 2, rarity: 1, makerSlimeId: maker.id, makerName: 'M', durability: 50 });
    }
    expect(await rows('storage', st.id, 'fried_meat')).toEqual([{ quantity: 4, rarity: 1, maker_slime_id: null }]);
    expect((await rows('storage', st.id, 'stone_axe')).map((r) => r.maker_slime_id)).toEqual([cook.id, other.id]);
    // Положить на склад — сливается с той же стопкой.
    const meat = (await items.listInventory(database, cook.id)).find((i) => i.type_key === 'fried_meat' && i.quality === 2);
    const atStorage = await moveTo(cook, free);
    await database.transaction((db) => houseService.putToStorage(db, atStorage, meat.id, 8, st.id));
    expect(await rows('storage', st.id, 'fried_meat')).toEqual([{ quantity: 12, rarity: 1, maker_slime_id: null }]);
    // Регрессия: снаряжение в сумке по-прежнему с подписью и классом.
    await items.addGear(database, cook.id, { typeKey: 'stone_axe', durability: 50, quality: 2, rarity: 2, makerSlimeId: cook.id, makerName: 'A' });
    expect(await rows('slime', cook.id, 'stone_axe')).toEqual([{ quantity: 1, rarity: 2, maker_slime_id: cook.id }]);
    await database.query("DELETE FROM items WHERE container_type = 'storage' AND container_id = $1", [st.id]);
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id = $1", [st.id]);
  });

  test('миграция 0051: стопки еды, разделённые подписью и классом, слиты; снаряжение, книги и «transit» не тронуты', async () => {
    const fs = require('fs');
    const path = require('path');
    const s = await slimeAt(cells[0]);
    const ins = (typeKey, q, quality, rarity, maker, extra = {}) => database.query(
      `INSERT INTO items (type_key, quantity, quality, rarity, maker_slime_id, maker_name, durability, attrs, container_type, container_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [typeKey, q, quality, rarity, maker, maker ? 'M' : null, extra.durability ?? null, JSON.stringify(extra.attrs || {}), extra.container || 'slime', s.id]);
    await ins('fried_meat', 4, 2, 1, s.id);
    await ins('fried_meat', 3, 2, 2, s.id);
    await ins('fried_meat', 14, 2, 1, null);
    await ins('fried_meat', 3, 1, 1, s.id); // другое качество
    const { rows: [axe] } = await ins('stone_axe', 1, 2, 2, s.id, { durability: 40 });
    const { rows: [tr] } = await ins('fried_meat', 5, 2, 1, s.id, { container: 'transit' });

    await database.query(fs.readFileSync(path.join(__dirname, '../../sql/migrations/0051_stacks_without_maker.sql'), 'utf8'));

    const { rows } = await database.query(
      "SELECT quantity::int AS quantity, quality, rarity, maker_slime_id, maker_name FROM items WHERE container_type = 'slime' AND container_id = $1 AND type_key = 'fried_meat' ORDER BY quality DESC",
      [s.id]);
    expect(rows).toEqual([
      { quantity: 21, quality: 2, rarity: 1, maker_slime_id: null, maker_name: null },
      { quantity: 3, quality: 1, rarity: 1, maker_slime_id: null, maker_name: null }
    ]);
    const { rows: [a] } = await database.query('SELECT rarity, maker_slime_id FROM items WHERE id = $1', [axe.id]);
    expect(a).toEqual({ rarity: 2, maker_slime_id: s.id });
    const { rows: [t] } = await database.query('SELECT quantity::int AS quantity, maker_slime_id FROM items WHERE id = $1', [tr.id]);
    expect(t).toEqual({ quantity: 5, maker_slime_id: null });
    await database.query("DELETE FROM items WHERE container_id = $1 AND container_type IN ('slime', 'transit')", [s.id]);
  });
});
