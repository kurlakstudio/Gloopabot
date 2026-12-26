// Интеграция слоя 9d-1: поселения (техдизайн слоя 9, §5.1–5.4). Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createScheduler } = require('../../src/worker/scheduler');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerBuildingHandlers } = require('../../src/handlers/building-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const settlement = require('../../src/services/settlementService');
const landService = require('../../src/services/landService');
const houseService = require('../../src/services/houseService');
const marketService = require('../../src/services/marketService');
const needs = require('../../src/sim/needs');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { BUILDINGS, LAND, REST } = require('../../src/constants/buildings');
const { SETTLEMENT } = require('../../src/constants/settlement');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
// Наборы проверяют работу построек на переработке (GDD §3.9.4, 2026-12-14) — закладываем их здесь.
const { enablePausedBuildings } = require('../utils/paused-buildings');
enablePausedBuildings();
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const zeroRng = { next: () => 0 };

describeDb('слой 9d-1: поселения (PostgreSQL)', () => {
  let clock;
  let activity;
  let scheduler;
  let cells; // клетки одной территории (не меньше 6)
  let target;
  let O; // владелец поселения
  let hall;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.INSPIRATION_MODE = 'test';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, slime_perks, quest_mastery, quests, pvp_fights, outlaws, casus_belli,
      war_calls, war_participants, wars, alliances, party_invites, party_members, parties, auction_lots, titles, realm_invites,
      realm_knowledge, realm_research, outbox, journal_entries, world_firsts, payments, inspiration_activations, trades,
      market_accounts, market_lots, shelters, site_contributions, buildings, raid_damage, raid_bosses, territory_reserves,
      slimes, houses, scheduled_events, cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    const { rows } = await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c WHERE c.territory_id =
      (SELECT c2.territory_id FROM cells c2 JOIN territories t ON t.id = c2.territory_id
        WHERE NOT t.is_starter_zone AND c2.terrain IN ('field', 'meadow') GROUP BY c2.territory_id HAVING count(*) >= 6 ORDER BY c2.territory_id LIMIT 1)
      AND c.terrain IN ('field', 'meadow') ORDER BY c.q, c.r`);
    cells = rows;
    target = rows[0].territory_id;
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  beforeEach(async () => {
    clock = createFakeClock(NEUTRAL_TIME);
    activity = createActivityService({ database, clock, rngFor: () => zeroRng });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, 'slime.think': async () => 'done' }
    });
    await database.query('DELETE FROM outbox');
  });

  let nextUser = 13000;
  async function newHouse(cell = cells[0]) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cell.q, cell.r]);
    return { slime: { ...(await players.getSlime(database, slime.id)), userId: nextUser }, houseId: slime.house_id, userId: nextUser };
  }
  const tx = (fn) => database.transaction(fn);
  const reload = (s) => players.getSlime(database, s.id);
  const moveTo = async (s, cell) => {
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [s.id, cell.q, cell.r]);
    return reload(s);
  };
  async function built(kind, cell, houseId) {
    const b = await land.createBuilding(database, { territoryId: cell.territory_id, q: cell.q, r: cell.r, kind, houseId });
    await land.setStatus(database, b.id, 'active', { completedAt: clock.now(), durability: BUILDINGS[kind].durability });
    return land.getBuilding(database, b.id);
  }
  async function finishActivity() {
    clock.advance(2 * HOUR);
    while (await scheduler.runOnce()) { /* дело */ }
  }

  test('ратуша: одна на территорию; постройки — без лимита и до неё', async () => {
    O = await newHouse(cells[0]);
    await land.setOwner(database, target, O.houseId, clock.now());
    await built('manor', cells[0], O.houseId);
    for (const c of cells.slice(1, 1 + LAND.extraBuildings)) await built('storage', c, O.houseId);
    const free = cells[1 + LAND.extraBuildings];
    let s = await moveTo(O.slime, free);
    const early = await tx((db) => landService.startSite(db, s, 'tavern')); // лимит снят (GDD §3.9.1)
    await database.query('DELETE FROM buildings WHERE id = $1', [early.id]);
    await expect(tx((db) => landService.startSite(db, s, 'town_hall_town'))).rejects.toMatchObject({ code: 'unknown' });
    const site = await tx((db) => landService.startSite(db, s, 'town_hall'));
    await tx(async (db) => landService.completeBuilding(db, await land.getBuilding(db, site.id), clock.now()));
    hall = await land.getBuilding(database, site.id);
    expect(await settlement.sizeOf(database, target)).toBe(1);
    s = await moveTo(O.slime, cells[1 + LAND.extraBuildings + 1]);
    await expect(tx((db) => landService.startSite(db, s, 'town_hall'))).rejects.toMatchObject({ code: 'has_hall' });
    const tavern = await tx((db) => landService.startSite(db, s, 'tavern'));
    await database.query('DELETE FROM buildings WHERE id = $1', [tavern.id]);
    // Клетка для мастерских теста бонусов.
    await database.query('DELETE FROM buildings WHERE q = $1 AND r = $2', [cells[3].q, cells[3].r]);
  });

  test('улучшение: нужен титул страны; стройка на клетке ратуши; одно поселение размера на единицу', async () => {
    let s = await moveTo(O.slime, hall);
    await expect(tx((db) => settlement.startUpgrade(db, s, hall.id))).rejects.toMatchObject({ code: 'need_title', details: { title: 'county' } });
    const { rows: [t] } = await database.query('SELECT district_id FROM territories WHERE id = $1', [target]);
    // Титул графства у господина — страна держит его.
    const liege = await newHouse(cells[0]);
    await database.query('UPDATE houses SET liege_house_id = $2 WHERE id = $1', [O.houseId, liege.houseId]);
    await database.query("INSERT INTO titles (kind, unit_id, house_id) VALUES ('county', $1, $2)", [t.district_id, liege.houseId]);
    s = await reload(O.slime);
    // Улучшения на переработке (GDD §3.9.4, 2026-12-14): закладка отказывает, кнопки нет.
    BUILDINGS.town_hall_town.disabled = true;
    try {
      await expect(tx((db) => settlement.startUpgrade(db, s, hall.id))).rejects.toMatchObject({ code: 'paused' });
    } finally { delete BUILDINGS.town_hall_town.disabled; }
    const site = await tx((db) => settlement.startUpgrade(db, s, hall.id));
    expect(site).toMatchObject({ kind: 'town_hall_town', upgrade_of: hall.id, q: hall.q, r: hall.r });
    expect(Number((await land.buildingAt(database, hall.q, hall.r)).id)).toBe(Number(hall.id)); // клетка — ратуши
    await expect(tx((db) => settlement.startUpgrade(db, s, hall.id))).rejects.toMatchObject({ code: 'upgrading' });

    // Снести ресурсы и построить: обычная стройка.
    for (const [k, n] of Object.entries(BUILDINGS.town_hall_town.cost)) await items.addToInventory(database, s.id, { typeKey: k, quantity: n });
    await tx((db) => landService.deliver(db, s, site.id));
    await items.saveSkill(database, s.id, 'construction', { practice: 1000, manual_successes: 5 }, clock.now());
    for (let i = 0; i < 40 && (await land.getBuilding(database, site.id)).status === 'site'; i++) {
      await activity.startBuild(s.id, site.id);
      await finishActivity();
    }
    hall = await land.getBuilding(database, hall.id);
    expect(settlement.levelOf(hall)).toBe(2);
    expect(hall.status).toBe('active');
    expect(await settlement.sizeOf(database, target)).toBe(2);

    // Второй городок в том же районе — нельзя.
    const { rows: [other] } = await database.query(
      `SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
        WHERE t.district_id = $1 AND t.id <> $2 AND NOT t.is_starter_zone LIMIT 1`, [t.district_id, target]
    );
    const R = await newHouse(other);
    await database.query('UPDATE houses SET liege_house_id = $2 WHERE id = $1', [R.houseId, liege.houseId]);
    await land.setOwner(database, other.territory_id, R.houseId, clock.now());
    // Смена владельца пересчитывает титулы — титул графства страны ставим заново.
    await database.query("INSERT INTO titles (kind, unit_id, house_id) VALUES ('county', $1, $2) ON CONFLICT (kind, unit_id) DO UPDATE SET house_id = $2", [t.district_id, liege.houseId]);
    const h2 = await built('town_hall', other, R.houseId);
    const allowedR = await settlement.allowedLevel(database, h2);
    expect(allowedR).toBe(2);
    await expect(tx(async (db) => settlement.startUpgrade(db, await reload(R.slime), h2.id))).rejects.toMatchObject({ code: 'taken' });
    await database.query('DELETE FROM buildings WHERE id = $1', [h2.id]);

    // Титул потерян — действует как посёлок; построенное остаётся.
    await database.query("DELETE FROM titles WHERE kind = 'county'");
    expect(await settlement.sizeOf(database, target)).toBe(1);
    await database.query("INSERT INTO titles (kind, unit_id, house_id) VALUES ('county', $1, $2)", [t.district_id, liege.houseId]);
  });

  test('бонусы: отдых, рынок, мастерская, наука', async () => {
    // Отдых в доме рода поселения: +20 % + 5 % × 2.
    const home = await built('house_home', cells[cells.length - 1], O.houseId);
    let s = await moveTo(O.slime, home);
    await tx((db) => houseService.settleHome(db, s, home.id, clock.now()));
    await database.query('UPDATE slimes SET fatigue = 50 WHERE id = $1', [s.id]);
    await activity.startSleep(s.id);
    clock.advance(10 * HOUR);
    while (await scheduler.runOnce()) { /* сон */ }
    s = await reload(O.slime);
    expect(houseService.restMultiplier(s, clock.now())).toBeCloseTo(1 + REST.bonus + 2 * SETTLEMENT.bonus.rest);

    // Рынок поселения: сбор −20 %.
    expect(marketService.listingFee(100, 10, 2)).toBe(Math.ceil(100 * 10 * 0.02 * 0.8));
    expect(marketService.listingFee(100, 10, 0)).toBe(20);

    // Мастерская: 20 мин × 0.75 × 0.9.
    const tannery = await built('tannery', cells[3], O.houseId);
    s = await moveTo(O.slime, tannery);
    await items.addToInventory(database, s.id, { typeKey: 'hide', quantity: 3 });
    await activity.startCraft(s.id, 'hide_armor');
    expect((await reload(s)).activity.minutes).toBeCloseTo(20 * 0.75 * 0.9);
    await finishActivity();
    await database.query('DELETE FROM buildings WHERE id = $1', [tannery.id]);

    // Библиотека: 1 + 2 очка.
    const lib = await built('library', cells[3], O.houseId);
    await database.query('UPDATE buildings SET state = $2 WHERE id = $1', [lib.id, JSON.stringify({ target: 'tax_law' })]);
    s = await moveTo(O.slime, lib);
    await activity.startResearch(s.id);
    await finishActivity();
    const { rows: [r] } = await database.query("SELECT points FROM realm_research WHERE knowledge = 'tax_law'");
    expect(r.points).toBe(3);
    await database.query('DELETE FROM realm_research');
    await database.query('DELETE FROM buildings WHERE id = $1', [lib.id]);
  });

  test('сутки: грязь, болезни, преступность; болезнь жителей, воры; городские дела снижают', async () => {
    const before = await settlement.density(database, hall, clock.now());
    expect(before.residents).toBe(1);
    await tx((db) => settlement.tick(db, clock.now(), () => 0));
    hall = await land.getBuilding(database, hall.id);
    expect(hall.state).toMatchObject(settlement.nextProblems({ filth: 0, disease: 0, crime: 0 }, { ...before, size: 2 }));

    // Грязь и болезни высоко — жители болеют, отдыха нет; преступность — воры.
    await database.query('UPDATE buildings SET state = state || $2 WHERE id = $1', [hall.id, JSON.stringify({ filth: 80, disease: 60, crime: 60 })]);
    const st = (await land.listBuildings(database, target)).find((b) => b.kind === 'storage');
    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('wood', 50, 'storage', $1)", [st.id]);
    await tx((db) => settlement.tick(db, clock.now(), () => 0));
    const resident = await reload(O.slime);
    expect(new Date(resident.sick_until).getTime()).toBeGreaterThan(clock.now().getTime());
    expect((await items.countByType(database, O.slime.id)).wood || 0).toBe(0);
    const { rows: [w] } = await database.query("SELECT quantity FROM items WHERE container_type = 'storage' AND container_id = $1 AND type_key = 'wood'", [st.id]);
    expect(Number(w.quantity)).toBe(45);
    expect(await settlement.sickHere(database, target)).toBe(true);
    const keys = (await database.query("SELECT payload->>'key' AS k FROM outbox")).rows.map((x) => x.k);
    expect(keys).toEqual(expect.arrayContaining(['settlement.theft']));

    // Болезнь: здоровье восстанавливается вдвое медленнее.
    const t0 = clock.now();
    const t1 = new Date(t0.getTime() + 60 * MIN);
    const healthy = needs.currentHp({ hp: 1, hpAt: t0, max: 1e9, now: t1 });
    const sick = needs.currentHp({ hp: 1, hpAt: t0, max: 1e9, now: t1, sickUntil: resident.sick_until });
    expect(sick - 1).toBeCloseTo((healthy - 1) / 2);

    // Уборка: −(5 + 10/20) = −5 (практика выше вехи без теории не растёт — берём 10).
    let s = await moveTo(O.slime, hall);
    await items.saveSkill(database, s.id, 'sweeping', { practice: 10, manual_successes: 0 }, clock.now());
    const filth = Number((await land.getBuilding(database, hall.id)).state.filth);
    await activity.startCityWork(s.id, 'sweeper');
    await finishActivity();
    expect(Number((await land.getBuilding(database, hall.id)).state.filth)).toBe(filth - 5);
    expect((await items.getSkill(database, s.id, 'sweeping')).practice).toBeGreaterThan(10);
    s = await moveTo(O.slime, cells[0]);
    await expect(activity.startCityWork(s.id, 'guard')).rejects.toMatchObject({ code: 'not_here' });
  });

  test('экран ратуши: размер, показатели, городские дела', async () => {
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    await moveTo(O.slime, hall);
    await database.query('UPDATE slimes SET activity = NULL WHERE id = $1', [O.slime.id]);
    const ctx = createCtx(O.userId);
    await bot.sendCallback(ctx, `h:bd:${hall.id}`);
    const out = ctx.out.edits[ctx.out.edits.length - 1];
    expect(out.text).toContain('городок');
    expect(out.text).toContain('Грязь');
    expect(buttons(out.extra)).toEqual(expect.arrayContaining([`st:w:${hall.id}:sweeper`, `st:up:${hall.id}`]));
    await bot.sendCallback(ctx, `st:up:${hall.id}`);
    expect(ctx.out.answers.pop()).toMatchObject({ text: expect.stringContaining('герцогство') });
    await bot.sendCallback(ctx, `st:w:${hall.id}:healer`);
    expect((await reload(O.slime)).activity).toMatchObject({ type: 'city', role: 'healer' });
  });

  test('кварталы (GDD §3.9.6): клетка ратуши — город без сбора и зверей; места по размеру, каждого вида по одной; рухнула ратуша — кварталы тоже', async () => {
    const combatSim = require('../../src/sim/combat');
    const gathering = require('../../src/sim/gathering');
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [O.slime.id]);
    let s = await moveTo(O.slime, hall);
    const cell = await world.getCellInfo(database, hall.q, hall.r);
    expect(cell.is_town).toBe(true);
    expect(gathering.gatherablesAt(cell.terrain, { town: cell.is_town })).toEqual([]);
    expect(combatSim.monstersAt({ terrain: cell.terrain, isStarterZone: false, regionKey: cell.region_key, town: true })).toEqual([]);
    await expect(activity.startGather(s.id, cell.terrain === 'meadow' ? 'berries' : 'wild_grain')).rejects.toMatchObject({ code: 'not_here' });

    // Городок — 6 кварталов; постройки встают в клетку ратуши.
    expect(await settlement.sizeOf(database, target)).toBe(2);
    const market = await tx((db) => landService.startSite(db, s, 'market'));
    expect(market).toMatchObject({ q: hall.q, r: hall.r });
    expect(Number(market.quarter_of)).toBe(Number(hall.id));
    await tx(async (db) => landService.completeBuilding(db, await land.getBuilding(db, market.id), clock.now()));
    // На клетке ратуши рынок — «здесь», хотя основная постройка клетки — ратуша.
    expect((await landService.buildingHere(database, s, 'market')).building.id).toBe(market.id);
    expect(Number((await land.buildingAt(database, hall.q, hall.r)).id)).toBe(Number(hall.id));
    await expect(tx((db) => landService.startSite(db, s, 'market'))).rejects.toMatchObject({ code: 'quarter_kind' });
    await expect(tx((db) => landService.startSite(db, s, 'farm'))).rejects.toMatchObject({ code: 'not_in_quarter' });
    await expect(tx((db) => landService.startSite(db, s, 'manor'))).rejects.toMatchObject({ code: 'not_in_quarter' });
    for (const kind of ['storage', 'tannery', 'tavern', 'quest_board', 'library']) await tx((db) => landService.startSite(db, s, kind));
    // Ткацкая — перерабатывающая (GDD §3.9.9): не для кварталов. Седьмой вид для квартала — только старый дом рода.
    await expect(tx((db) => landService.startSite(db, s, 'weaving'))).rejects.toMatchObject({ code: 'not_in_quarter' });
    delete BUILDINGS.house_home.disabled;
    try {
      await expect(tx((db) => landService.startSite(db, s, 'house_home'))).rejects.toMatchObject({ code: 'quarters_full', details: { max: 6 } });
    } finally { BUILDINGS.house_home.disabled = true; }

    // Экраны: «что строим» на клетке ратуши — кварталы; на экране ратуши — список города.
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    require('../../src/handlers/land-handlers').registerLandHandlers(bot, { database, activity, ...screen });
    const ctx = createCtx(O.userId);
    await bot.sendCallback(ctx, `h:bd:${hall.id}`);
    const hallScreen = ctx.out.edits.at(-1);
    expect(hallScreen.text).toContain('Кварталы города: занято 6 из 6');
    expect(buttons(hallScreen.extra)).toContain(`h:bd:${market.id}`);
    await bot.sendCallback(ctx, 'l:nk');
    expect(ctx.out.edits.at(-1).text).toContain('Квартал города');
    expect(ctx.out.edits.at(-1).text).not.toContain('Ферма');

    // Ратуша рухнула от неуплаты — кварталы вместе с ней.
    await database.query("UPDATE buildings SET durability = 1 WHERE id = $1", [hall.id]);
    await database.query("DELETE FROM items WHERE container_type = 'storage'");
    await tx((db) => houseService.collectUpkeep(db, clock.now()));
    expect((await land.getBuilding(database, hall.id)).status).toBe('ruined');
    const { rows } = await database.query("SELECT DISTINCT status FROM buildings WHERE quarter_of = $1", [hall.id]);
    expect(rows.map((r) => r.status)).toEqual(['ruined']);
    s = await reload(O.slime);
    expect((await world.getCellInfo(database, hall.q, hall.r)).is_town).toBe(false); // снова обычная клетка
  });
});
