// Шалаш (GDD §3.9.4): на ничьей земле без претензии на неё, склад на клетке, ночлег. Нужна DATABASE_URL_TEST.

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
const landService = require('../../src/services/landService');
const houseService = require('../../src/services/houseService');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { BUILDINGS, LAND, REST } = require('../../src/constants/buildings');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const HOUR = 60 * 60 * 1000;

describeDb('шалаш (PostgreSQL)', () => {
  let clock;
  let activity;
  let scheduler;
  let spots; // по 2 клетки в 5 разных ничьих территориях
  let A;
  let hut;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.INSPIRATION_MODE = 'test';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, slime_waypoints, outbox, journal_entries, shelters, site_contributions,
      casus_belli, buildings, slimes, houses, scheduled_events, cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    const { rows } = await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND c.terrain IN ('field', 'meadow') ORDER BY c.territory_id, c.q, c.r`);
    const byT = new Map();
    for (const c of rows) (byT.get(c.territory_id) || byT.set(c.territory_id, []).get(c.territory_id)).push(c);
    spots = [...byT.values()].filter((cs) => cs.length >= 2).slice(0, 5);
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  beforeEach(() => {
    clock = createFakeClock(NEUTRAL_TIME);
    activity = createActivityService({ database, clock, rngFor: () => ({ next: () => 0 }) });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, 'slime.think': async () => 'done' }
    });
  });

  let nextUser = 17000;
  async function newHouse(cell) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cell.q, cell.r]);
    return { slime: await players.getSlime(database, slime.id), houseId: slime.house_id, userId: nextUser };
  }
  const tx = (fn) => database.transaction(fn);
  const moveTo = async (s, cell) => {
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [s.id, cell.q, cell.r]);
    return players.getSlime(database, s.id);
  };
  async function buildHut(s) {
    const site = await tx((db) => landService.startSite(db, s, 'hut'));
    await tx(async (db) => landService.completeBuilding(db, await land.getBuilding(db, site.id), clock.now()));
    return land.getBuilding(database, site.id);
  }

  test('ставится на ничьей земле, земля остаётся ничьей; до 3 у рода, один на клетку; чужая земля — нельзя', async () => {
    A = await newHouse(spots[0][0]);
    hut = await buildHut(A.slime);
    expect(hut).toMatchObject({ kind: 'hut', status: 'active', house_id: A.houseId });
    expect((await land.getTerritory(database, spots[0][0].territory_id)).owner_house_id).toBeNull();
    await expect(tx(async (db) => landService.startSite(db, await moveTo(A.slime, spots[0][0]), 'hut'))).rejects.toMatchObject({ code: 'hut_here' });
    // Соседняя клетка той же территории — можно (правило — на клетку, не на территорию).
    const second = await buildHut(await moveTo(A.slime, spots[0][1]));
    expect(second.territory_id).toBe(hut.territory_id);
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id = $1", [second.id]);
    // Другой род на клетке чужого шалаша — свой поставить может.
    const E = await newHouse(spots[0][0]);
    const other = await buildHut(E.slime);
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id = $1", [other.id]);
    await buildHut(await moveTo(A.slime, spots[1][0]));
    await buildHut(await moveTo(A.slime, spots[2][0]));
    await expect(tx(async (db) => landService.startSite(db, await moveTo(A.slime, spots[3][0]), 'hut')))
      .rejects.toMatchObject({ code: 'hut_limit', details: { max: LAND.hutsPerHouse } });
    const B = await newHouse(spots[4][0]);
    await land.setOwner(database, spots[4][0].territory_id, B.houseId, clock.now());
    await database.query("UPDATE buildings SET status = 'ruined' WHERE kind = 'hut' AND territory_id = $1", [spots[2][0].territory_id]);
    await expect(tx(async (db) => landService.startSite(db, await moveTo(A.slime, spots[4][1]), 'hut'))).rejects.toMatchObject({ code: 'hut_owned' });
  });

  test('склад шалаша — на его клетке, 10 видов; ночлег с отдыхом +10 %', async () => {
    let s = await moveTo(A.slime, hut);
    expect(Number((await houseService.storageHere(database, s)).id)).toBe(Number(hut.id));
    const kinds = ['herbs', 'reed', 'clay', 'flax', 'berries', 'wild_grain', 'mushrooms', 'wood', 'stone', 'fish', 'meat'];
    for (const k of kinds) await items.addToInventory(database, s.id, { typeKey: k, quantity: 1 });
    const inv = await items.listInventory(database, s.id);
    for (const it of inv.filter((i) => kinds.slice(0, 10).includes(i.type_key))) await tx((db) => houseService.putToStorage(db, s, it.id, 1));
    const meat = inv.find((i) => i.type_key === 'meat');
    await expect(tx((db) => houseService.putToStorage(db, s, meat.id, 1))).rejects.toMatchObject({ code: 'full' });
    expect(await houseService.storageHere(database, await moveTo(A.slime, spots[0][1]))).toBeNull(); // соседняя клетка — нет

    // Склад рода на той же территории: на клетке шалаша — склад шалаша, на соседней — склад рода.
    const st = await land.createBuilding(database, { territoryId: spots[0][1].territory_id, q: spots[0][1].q, r: spots[0][1].r, kind: 'storage', houseId: A.houseId });
    await land.setStatus(database, st.id, 'active', { completedAt: clock.now(), durability: 300 });
    expect(Number((await houseService.storageHere(database, await moveTo(A.slime, hut))).id)).toBe(Number(hut.id));
    expect(Number((await houseService.storageHere(database, await moveTo(A.slime, spots[0][1]))).id)).toBe(Number(st.id));
    await database.query('DELETE FROM buildings WHERE id = $1', [st.id]);

    s = await moveTo(A.slime, hut);
    await tx((db) => houseService.settleHome(db, s, hut.id, clock.now()));
    await database.query('UPDATE slimes SET fatigue = 50 WHERE id = $1', [s.id]);
    // Экраны (GDD §3.5.1, вопрос игрока 2026-12-12): на клетке убежища — «Поспать в убежище», «ты здесь»;
    // в стороне — «где придётся», направление и шаги, «Идти в убежище»; во сне видно, где спит.
    {
      const bot = createFakeBot();
      const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
      const ctx = createCtx(A.userId);
      await bot.sendCallback(ctx, 'm:work');
      let work = ctx.out.edits.at(-1);
      expect(work.text).toContain('🛏 Убежище: Шалаш');
      expect(work.text).toContain('ты здесь, сон даст отдых');
      expect(work.extra.reply_markup.inline_keyboard.flat().some((b) => b.text === '🛏 Поспать в убежище (Шалаш)')).toBe(true);
      expect(buttons(work.extra)).not.toContain(`s:goto:b:${hut.id}`);
      await moveTo(A.slime, spots[0][1]);
      await bot.sendCallback(ctx, 'm:work');
      work = ctx.out.edits.at(-1);
      expect(work.text).toMatch(/🛏 Убежище: Шалаш \(-?\d+, -?\d+\) — .+, шаг/);
      expect(work.text).toContain('спать с отдыхом — только там');
      expect(work.extra.reply_markup.inline_keyboard.flat().some((b) => b.text === '💤 Поспать где придётся')).toBe(true);
      expect(buttons(work.extra)).toContain(`s:goto:b:${hut.id}`);
      await bot.sendCallback(ctx, 'm:slime');
      expect(ctx.out.edits.at(-1).text).toContain('спать с отдыхом — только там');
      s = await moveTo(A.slime, hut);
    }
    await activity.startSleep(s.id);
    expect((await players.getSlime(database, s.id)).activity).toMatchObject({ type: 'sleep', shelter: true, minutes: 120 }); // 50 усталости при 25/ч
    {
      const bot = createFakeBot();
      registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
      const ctx = createCtx(A.userId);
      await bot.sendCallback(ctx, 'm:slime');
      expect(ctx.out.edits.at(-1).text).toContain('🛏 Спит в убежище — ещё');
    }
    clock.advance(10 * HOUR);
    while (await scheduler.runOnce()) { /* сон */ }
    s = await players.getSlime(database, s.id);
    expect(houseService.restMultiplier(s, clock.now())).toBeCloseTo(1 + BUILDINGS.hut.shelter.restBonus);
    expect(BUILDINGS.hut.shelter.restBonus).toBeLessThan(REST.bonus);
  });

  test('чужой род занял землю или земля потеряна — шалаш остаётся своему роду; чужой может разграбить', async () => {
    const C = await newHouse(spots[0][1]);
    const manor = await tx((db) => landService.startSite(db, C.slime, 'manor'));
    await tx(async (db) => landService.completeBuilding(db, await land.getBuilding(db, manor.id), clock.now()));
    expect((await land.getTerritory(database, hut.territory_id)).owner_house_id).toBe(C.houseId);
    expect(await land.getBuilding(database, hut.id)).toMatchObject({ house_id: A.houseId, status: 'active' });

    // Земля снова ничья (срок закрепления) — усадьба заброшена, шалаш — нет.
    await database.query('UPDATE territories SET hold_until = $2 WHERE id = $1', [hut.territory_id, clock.now()]);
    await tx((db) => landService.checkLand(db, clock.now()));
    expect((await land.getBuilding(database, manor.id)).status).toBe('abandoned');
    expect(await land.getBuilding(database, hut.id)).toMatchObject({ house_id: A.houseId, status: 'active' });

    const thief = await moveTo(C.slime, hut);
    await expect(activity.startBanditry(thief.id, hut.id)).resolves.toBeTruthy();
  });

  test('в стартовой зоне шалаш можно, усадьбу и прочее — нет', async () => {
    const { rows: [start] } = await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE t.is_starter_zone AND c.terrain IN ('field', 'meadow')
        AND NOT EXISTS (SELECT 1 FROM buildings b WHERE b.q = c.q AND b.r = c.r) LIMIT 1`);
    const E = await newHouse(start);
    await expect(tx((db) => landService.startSite(db, E.slime, 'manor'))).rejects.toMatchObject({ code: 'starter_zone' });
    await expect(tx((db) => landService.startSite(db, E.slime, 'quarry'))).rejects.toMatchObject({ code: 'starter_zone' });
    // Склад рода на переработке (GDD §3.9.4, 2026-12-14) — не закладывается нигде.
    await expect(tx((db) => landService.startSite(db, E.slime, 'storage'))).rejects.toMatchObject({ code: 'unknown' });
    const h = await buildHut(E.slime);
    expect(h).toMatchObject({ kind: 'hut', status: 'active', house_id: E.houseId });
  });

  test('своя земля: в «Заложить» — только шалаш, добывающие и перерабатывающие; постройки на переработке — нет (GDD §3.9.4, 2026-12-14)', async () => {
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    require('../../src/handlers/land-handlers').registerLandHandlers(bot, { database, activity, ...screen });
    const cell = spots[4][1];
    const F = await newHouse(cell);
    await land.setOwner(database, cell.territory_id, F.houseId, new Date());
    const ctx = createCtx(F.userId);
    await bot.sendCallback(ctx, 'l:nk');
    // Сначала вид постройки (2027-01-02), в нём список — страницами (текст Telegram ≤ 4096): собираем все.
    const groups = buttons(ctx.out.edits.at(-1).extra).filter((b) => b.startsWith('l:ng:'));
    expect(groups).toEqual(expect.arrayContaining(['l:ng:land', 'l:ng:extract', 'l:ng:process', 'l:ng:farm']));
    const kinds = [];
    for (const group of groups) {
      await bot.sendCallback(ctx, group);
      for (let page = 0; ; page++) {
        const { text, extra } = ctx.out.edits.at(-1);
        expect(text.length).toBeLessThan(4096);
        kinds.push(...buttons(extra).filter((b) => b.startsWith('l:new:')).map((b) => b.slice(6)));
        const next = buttons(extra).find((b) => b === `${group}:${page + 1}`);
        if (!next) break;
        await bot.sendCallback(ctx, next);
      }
    }
    const extractNow = await (async () => { await bot.sendCallback(ctx, 'l:ng:extract'); return buttons(ctx.out.edits.at(-1).extra); })();
    expect(extractNow.filter((b) => b.startsWith('l:new:')).every((b) => BUILDINGS[b.slice(6)].extract)).toBe(true);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect(kinds).toContain('hut');
    expect(kinds).toContain('coop'); // фермерская на любой клетке (GDD §3.9.11)
    expect(kinds.filter((k) => k !== 'hut' && !BUILDINGS[k].extract && !BUILDINGS[k].yard)).toEqual(['smelter', 'potter_workshop', 'smithy', 'weaving', 'sugar_house', 'eatery', 'mint']); // GDD §3.9.9
    for (const off of ['storage', 'tavern', 'tannery', 'market', 'library', 'town_hall']) expect(kinds).not.toContain(off);
    await expect(tx((db) => landService.startSite(db, F.slime, 'tannery'))).rejects.toMatchObject({ code: 'unknown' });
    await land.setOwner(database, cell.territory_id, null, new Date());
  });

  test('экраны: на ничьей земле — «Поставить шалаш»; у шалаша — ночлег и склад', async () => {
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    require('../../src/handlers/land-handlers').registerLandHandlers(bot, { database, activity, ...screen });
    const D = await newHouse(spots[3][1]);
    const ctx = createCtx(D.userId);
    await bot.sendCallback(ctx, 'l:open');
    expect(buttons(ctx.out.edits.at(-1).extra)).toEqual(expect.arrayContaining(['l:new:manor', 'l:new:hut']));

    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [A.slime.id]);
    await moveTo(A.slime, hut);
    const a = createCtx(A.userId);
    // Шалаш своего рода здесь уже стоит — кнопки второго нет.
    await bot.sendCallback(a, 'l:open');
    expect(buttons(a.out.edits.at(-1).extra)).not.toContain('l:new:hut');
    await bot.sendCallback(a, `h:bd:${hut.id}`);
    const out = a.out.edits.at(-1);
    expect(out.text).toContain('Шалаш');
    expect(out.text).toContain('Содержание: не нужно');
    expect(buttons(out.extra)).toEqual(expect.arrayContaining([`h:sh:${hut.id}`, `h:st:${hut.id}`]));
    // Склад шалаша так и называется — не «Склад рода».
    await bot.sendCallback(a, `h:st:${hut.id}`);
    expect(a.out.edits.at(-1).text).toContain('Склад шалаша');
    expect(a.out.edits.at(-1).text).not.toContain('Склад рода');
    expect(buttons(a.out.edits.at(-1).extra)).toContain(`h:bd:${hut.id}`); // «🏠 Шалаш» — в карточку шалаша
    expect(JSON.stringify(a.out.edits.at(-1).extra)).toContain('🏠 Шалаш');
    // «Положить всё, кроме еды»: еда остаётся в сумке, остальное — на склад.
    await database.query("DELETE FROM items WHERE container_type = 'storage' AND container_id = $1", [hut.id]);
    await items.addToInventory(database, A.slime.id, { typeKey: 'wood', quantity: 3 });
    await items.addToInventory(database, A.slime.id, { typeKey: 'berries', quantity: 2 });
    await bot.sendCallback(a, `h:pt:${hut.id}`);
    expect(buttons(a.out.edits.at(-1).extra)).toEqual(expect.arrayContaining([`h:pa:all:${hut.id}`, `h:pa:nofood:${hut.id}`]));
    await bot.sendCallback(a, `h:pa:nofood:${hut.id}`);
    const bag = await items.countByType(database, A.slime.id);
    expect(bag.berries).toBe(2);
    expect(bag.wood || 0).toBe(0);
    expect(a.out.edits.at(-1).text).toContain('Древесина');
  });

  test('«🏰 Земля»: у каждой постройки — чья она: «твой род» или «род «имя»» (баг 2026-12-11)', async () => {
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    require('../../src/handlers/land-handlers').registerLandHandlers(bot, { database, activity, ...screen });
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [A.slime.id]);
    await moveTo(A.slime, hut);
    const own = createCtx(A.userId);
    await bot.sendCallback(own, 'l:open');
    const mine = own.out.edits.at(-1);
    expect(mine.text).toMatch(/Шалаш \(клетка [^)]+\) · твой род/);
    const btn = (out) => out.extra.reply_markup.inline_keyboard.flat().find((b) => b.callback_data === `h:bd:${hut.id}`);
    expect(btn(mine).text).toBe('🏠 Шалаш · твой род');

    // Чужой род на той же клетке видит, чей шалаш; имя рода с HTML экранируется в тексте, на кнопке — как есть.
    await database.query("UPDATE houses SET name = 'Липкие <Б>' WHERE id = $1", [A.houseId]);
    const F = await newHouse(hut);
    const other = createCtx(F.userId);
    await bot.sendCallback(other, 'l:open');
    const theirs = other.out.edits.at(-1);
    expect(theirs.text).toContain('· род «Липкие &lt;Б&gt;»');
    expect(theirs.text).not.toContain('твой род');
    expect(btn(theirs).text).toBe('🏠 Шалаш · род «Липкие <Б>»');
    // Карточка шалаша — тоже «Чья».
    await bot.sendCallback(other, `h:bd:${hut.id}`);
    expect(other.out.edits.at(-1).text).toContain('👤 Чья: род «Липкие &lt;Б&gt;»');
    await bot.sendCallback(own, `h:bd:${hut.id}`);
    expect(own.out.edits.at(-1).text).toContain('👤 Чья: твой род');
    await database.query('UPDATE houses SET name = NULL WHERE id = $1', [A.houseId]);

    // Чужая стройка шалаша в стартовой зоне: «🔨 Строить» в «Делах» и экран стройки говорят, чья она.
    const { rows: [start] } = await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE t.is_starter_zone AND c.terrain IN ('field', 'meadow')
        AND NOT EXISTS (SELECT 1 FROM buildings b WHERE b.q = c.q AND b.r = c.r) ORDER BY c.q DESC, c.r LIMIT 1`);
    const G = await newHouse(start);
    const site = await tx((db) => landService.startSite(db, G.slime, 'hut'));
    await tx(async (db) => {
      await land.addSiteStock(db, site.id, 'herbs', 5);
    });
    expect((await land.siteStock(database, site.id)).herbs).toBe(5);
    await moveTo(F.slime, start);
    await bot.sendCallback(other, 'm:work');
    const work = other.out.edits.at(-1) || other.out.replies.at(-1);
    const build = work.extra.reply_markup.inline_keyboard.flat().find((b) => b.callback_data === `l:b:${site.id}`);
    expect(build.text).toBe('🔨 Строить: Шалаш — 0% · безфамильный род');
    await bot.sendCallback(other, `l:s:${site.id}`);
    expect(other.out.edits.at(-1).text).toContain('👤 Чья: безфамильный род');
  });

  test('чужая стройка: вопрос «точно помочь?», хозяину — «тебе помог» с шуткой, не чаще раза в 6 ч', async () => {
    const { renderMessage } = require('../../src/worker/sender');
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    require('../../src/handlers/land-handlers').registerLandHandlers(bot, { database, activity, ...screen });
    const { rows: [start] } = await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE t.is_starter_zone AND c.terrain IN ('field', 'meadow')
        AND NOT EXISTS (SELECT 1 FROM buildings b WHERE b.q = c.q AND b.r = c.r) ORDER BY c.q, c.r LIMIT 1`);
    const owner = await newHouse(start);
    const helper = await newHouse(start);
    const site = await tx((db) => landService.startSite(db, owner.slime, 'hut'));
    await database.query('DELETE FROM outbox');
    const ctx = createCtx(helper.userId);

    // «Строить» на чужой стройке — сначала вопрос, дело не началось.
    await bot.sendCallback(ctx, `l:dl:${site.id}`);
    let out = ctx.out.edits.at(-1);
    expect(out.text).toContain(`Сдать материалы роду «безфамильный»`);
    expect(out.text).toContain('Тебе — практика «Поручений»');
    expect(out.text).toMatch(/<i>.+<\/i>/);
    expect(buttons(out.extra)).toEqual([`l:dlf:${site.id}`, `l:s:${site.id}`]);
    await bot.sendCallback(ctx, `l:dlf:${site.id}`);
    expect(ctx.out.edits.at(-1).text).toContain('Травы');
    // Есть нужное в сумке — «Сдать материалы» прямо в «Делах» (пожелание P4); пусто — кнопки нет.
    const inWork = async () => { await bot.sendCallback(ctx, 'm:work'); return ctx.out.edits.at(-1).extra.reply_markup.inline_keyboard.flat().find((b) => b.callback_data === `l:dl:${site.id}`); };
    expect(await inWork()).toBeUndefined();
    await items.addToInventory(database, helper.slime.id, { typeKey: 'herbs', quantity: 1 });
    expect((await inWork()).text).toBe('🏗 Сдать материалы: Шалаш · безфамильный род');
    await database.query('DELETE FROM items WHERE container_type = $1 AND container_id = $2', ['slime', helper.slime.id]);
    await bot.sendCallback(ctx, `l:dlf:${site.id}`);
    // На экране сдачи и в ответе — чья стройка (пожелание игрока 2026-12-12: «случайно вкладывал ресы другому»).
    expect(ctx.out.edits.at(-1).text).toContain('👤 Чья: безфамильный род');
    await items.addToInventory(database, helper.slime.id, { typeKey: 'herbs', quantity: 10 });
    await bot.sendCallback(ctx, `l:dla:${site.id}`);
    expect((await land.siteStock(database, site.id)).herbs).toBe(10);
    expect(ctx.out.answers.at(-1)).toBe('Сдано на чужую стройку (безфамильный род): 🌿 Травы ×10');
    // Сдача на чужую стройку — практика «Поручений» (GDD §5.2), одно действие.
    const questing = async (slimeId) => Number((await items.getSkill(database, slimeId, 'questing')).practice);
    const q1 = await questing(helper.slime.id);
    expect(q1).toBeGreaterThan(0);

    await bot.sendCallback(ctx, `l:b:${site.id}`);
    out = ctx.out.edits.at(-1);
    expect(out.text).toContain(`Помочь роду «безфамильный» строить?`);
    expect(out.text).toContain('практика «Строительства» и «Поручений»');
    expect(buttons(out.extra)).toEqual([`l:bf:${site.id}`, `l:s:${site.id}`]);
    expect((await players.getSlime(database, helper.slime.id)).activity).toBeNull();
    await bot.sendCallback(ctx, `l:bf:${site.id}`);
    expect((await players.getSlime(database, helper.slime.id)).activity.type).toBe('build');

    const help = async () => (await database.query(
      "SELECT chat_id, payload FROM outbox WHERE payload->>'key' LIKE 'build.helped%' ORDER BY id"
    )).rows;
    const step = async () => {
      await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [helper.slime.id]);
      await activity.startBuild(helper.slime.id, site.id);
      clock.advance(60 * 60 * 1000);
      await scheduler.runOnce();
    };
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [helper.slime.id]);
    await step();
    let msgs = await help();
    expect(msgs.map((m) => m.payload.key)).toEqual(['build.helped_delivered', 'build.helped']);
    // Шаг стройки на чужой стройке — ещё «Поручения» и, как раньше, «Строительство».
    expect(await questing(helper.slime.id)).toBeGreaterThan(q1);
    expect(Number((await items.getSkill(database, helper.slime.id, 'construction')).practice)).toBeGreaterThan(0);
    expect(msgs.every((m) => Number(m.chat_id) === owner.userId)).toBe(true);
    const text = renderMessage(msgs[1].payload, 'ru');
    expect(text).toContain(`🤝 ${helper.slime.name} из рода «безфамильный» помог строить твой «Шалаш»`);
    expect(text).toMatch(/<i>[^{}]+<\/i>$/);
    expect(renderMessage(msgs[0].payload, 'ru')).toContain('🌿 Травы ×10');
    // «Строить ещё» у помощника — без повторного вопроса.
    const again = (await database.query(
      "SELECT payload FROM outbox WHERE payload->>'key' = 'build.progress' ORDER BY id DESC LIMIT 1"
    )).rows[0];
    expect(again.payload.buttons[0].data).toMatch(new RegExp(`^l:bf:${site.id}`));

    await step(); // через час — молчим
    expect((await help()).length).toBe(2);
    await tx((db) => land.addSiteStock(db, site.id, 'herbs', 10));
    clock.advance(6 * 60 * 60 * 1000);
    await step(); // прошло больше 6 ч — снова
    msgs = await help();
    expect(msgs.map((m) => m.payload.key)).toEqual(['build.helped_delivered', 'build.helped', 'build.helped']);

    // Своя стройка — без вопроса и без уведомлений себе.
    const ownCtx = createCtx(owner.userId);
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [owner.slime.id]);
    await bot.sendCallback(ownCtx, `l:b:${site.id}`);
    expect((await players.getSlime(database, owner.slime.id)).activity.type).toBe('build');
    // Своя стройка «Поручения» не качает (регрессия: «Строительство» растёт).
    clock.advance(60 * 60 * 1000);
    await scheduler.runOnce();
    expect(await questing(owner.slime.id)).toBe(0);
    expect(Number((await items.getSkill(database, owner.slime.id, 'construction')).practice)).toBeGreaterThan(0);
  });

  test('шалаш строится — «Поставить шалаш» на другой клетке сначала спрашивает: к стройке, отменить, всё равно новый (баг 2026-12-11)', async () => {
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    require('../../src/handlers/land-handlers').registerLandHandlers(bot, { database, activity, ...screen });
    const G = await newHouse(spots[1][1]);
    const ctx = createCtx(G.userId);
    // Первый шалаш — без вопроса, как раньше.
    await bot.sendCallback(ctx, 'l:new:hut');
    const [site] = await land.listHouseHuts(database, G.houseId);
    expect(site).toMatchObject({ status: 'site', q: spots[1][1].q, r: spots[1][1].r });
    await items.addToInventory(database, G.slime.id, { typeKey: 'herbs', quantity: 12 });
    await tx(async (db) => landService.deliver(db, await players.getSlime(db, G.slime.id), site.id));
    expect((await items.countByType(database, G.slime.id)).herbs || 0).toBe(0);

    // Собрал траву на другой клетке и жмёт «Поставить шалаш» — сначала вопрос, стройка не появляется.
    await moveTo(G.slime, spots[2][1]);
    await bot.sendCallback(ctx, 'l:new:hut');
    let out = ctx.out.edits.at(-1);
    expect(out.text).toContain('У рода уже строится шалаш');
    expect(out.text).toContain('Сдать материалы');
    expect(out.text).toContain('Травы ×12');
    expect(buttons(out.extra)).toEqual(expect.arrayContaining([`l:s:${site.id}`, `l:hx:${site.id}`, 'l:nh']));
    expect(await land.listHouseHuts(database, G.houseId)).toHaveLength(1);

    // «Отменить» — стройка отменена, трава вернулась, вопроса больше нет — экран «Земля».
    await bot.sendCallback(ctx, `l:hx:${site.id}`);
    expect((await land.getBuilding(database, site.id)).status).toBe('cancelled');
    expect((await items.countByType(database, G.slime.id)).herbs).toBe(12);
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain('l:new:hut');

    // Строек нет — шалаш ставится сразу; ещё один на другой клетке — через «Всё равно новый здесь».
    await bot.sendCallback(ctx, 'l:new:hut');
    await moveTo(G.slime, spots[1][1]);
    await bot.sendCallback(ctx, 'l:new:hut');
    expect(await land.listHouseHuts(database, G.houseId)).toHaveLength(1);
    await bot.sendCallback(ctx, 'l:nh');
    const huts = await land.listHouseHuts(database, G.houseId);
    expect(huts.map((h) => h.status)).toEqual(['site', 'site']);
    // На клетке, где своя стройка шалаша, «новый здесь» не предлагается.
    await bot.sendCallback(ctx, 'l:new:hut');
    expect(buttons(ctx.out.edits.at(-1).extra)).not.toContain('l:nh');
    expect(ctx.out.edits.at(-1).text).not.toContain('Шалашей у рода уже');

    // Регрессия: «❌ Отменить стройку» со стройплощадки — как раньше, на экран «Земля».
    await bot.sendCallback(ctx, `l:x:${huts[1].id}`);
    expect((await land.getBuilding(database, huts[1].id)).status).toBe('cancelled');
    expect(ctx.out.edits.at(-1).text).not.toContain('У рода уже строится шалаш');
    await tx(async (db) => landService.cancelSite(db, await land.getBuilding(db, huts[0].id), clock.now()));
  });

  test('/admin_huts_reset: шалаши своего рода снесены, трава в сумке ровно n; чужие не тронуты; повтор — то же', async () => {
    const { resetHuts } = require('../../src/services/adminHutService');
    const H = await newHouse(spots[1][1]);
    const O = await newHouse(spots[1][1]);
    const built = await buildHut(H.slime);
    await tx((db) => houseService.settleHome(db, H.slime, built.id, clock.now()));
    const site = await tx(async (db) => landService.startSite(db, await moveTo(H.slime, spots[2][1]), 'hut'));
    const foreign = await tx((db) => landService.startSite(db, O.slime, 'hut'));
    await items.addToInventory(database, H.slime.id, { typeKey: 'herbs', quantity: 50 });
    expect(await tx((db) => resetHuts(db, H.houseId, H.slime.id, 30))).toEqual({ huts: 2, herbs: 30 });
    expect((await land.getBuilding(database, built.id)).status).toBe('ruined');
    expect((await land.getBuilding(database, site.id)).status).toBe('cancelled');
    expect((await land.getBuilding(database, foreign.id)).status).toBe('site');
    expect((await database.query('SELECT 1 FROM shelters WHERE building_id = $1', [built.id])).rows).toHaveLength(0);
    expect((await items.countByType(database, H.slime.id)).herbs).toBe(30);
    expect(await tx((db) => resetHuts(db, H.houseId, H.slime.id, 30))).toEqual({ huts: 0, herbs: 30 });
    expect((await items.countByType(database, H.slime.id)).herbs).toBe(30);
    await tx((db) => resetHuts(db, O.houseId, O.slime.id, 0));
  });
  test('/admin_free_cell: слайм на свободной клетке своей земли, там «Заложить» → выбор вида; повтор — «уже»; нет земли, занят, плохой ландшафт — отказ; не админу — тишина', async () => {
    const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
    const H = await newHouse(spots[4][0]);
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = String(H.userId);
    try {
      const bot = createFakeBot();
      const movement = createMovementService({ database, clock });
      const screen = registerSlimeHandlers(bot, { database, movement, activity });
      require('../../src/handlers/land-handlers').registerLandHandlers(bot, { database, activity, ...screen });
      registerAdminHandlers(bot, { database });
      const ctx = createCtx(H.userId);

      await bot.sendCommand(ctx, 'admin_free_cell');
      expect(ctx.out.replies.at(-1).text).toContain('нет своей земли');
      ctx.match = 'lava';
      await bot.sendCommand(ctx, 'admin_free_cell', '/admin_free_cell lava');
      expect(ctx.out.replies.at(-1).text).toContain('Синтаксис: /admin_free_cell');
      ctx.match = '';

      await bot.sendCommand(ctx, 'admin_manor_hut'); // своя земля, слайм — на клетке усадьбы (занята)
      await bot.sendCommand(ctx, 'admin_free_cell');
      expect(ctx.out.replies.at(-1).text).toContain('Слайм на свободной клетке своей земли');
      const s = await players.getSlime(database, H.slime.id);
      expect(await land.cellOccupied(database, s.q, s.r)).toBe(false);
      const cell = await world.getCellInfo(database, s.q, s.r);
      expect((await land.ownerInfo(database, cell.territory_id)).owner_house_id).toBe(H.houseId);
      await bot.sendCommand(ctx, 'admin_free_cell');
      expect(ctx.out.replies.at(-1).text).toContain('уже на свободной клетке');
      expect(await players.getSlime(database, H.slime.id)).toMatchObject({ q: s.q, r: s.r });

      await bot.sendCallback(ctx, 'l:open');
      expect(buttons(ctx.out.edits.at(-1).extra)).toContain('l:nk');
      await bot.sendCallback(ctx, 'l:nk');
      expect(ctx.out.edits.at(-1).text).toContain('Выбери вид постройки');

      await database.query('UPDATE slimes SET activity = $2 WHERE id = $1', [H.slime.id, JSON.stringify({ type: 'gather' })]);
      ctx.match = '';
      await bot.sendCommand(ctx, 'admin_free_cell');
      expect(ctx.out.replies.at(-1).text).toContain('Слайм занят');
      await database.query('UPDATE slimes SET activity = NULL WHERE id = $1', [H.slime.id]);

      const O = await newHouse(spots[4][0]);
      const octx = createCtx(O.userId);
      await bot.sendCommand(octx, 'admin_free_cell');
      expect(octx.out.replies).toHaveLength(0);
    } finally {
      process.env.ADMIN_IDS = prevAdmins ?? '';
    }
  });

  test('/admin_manor_hut: усадьба и шалаш рода на одной клетке, слайм там, в 🎒 оба склада; повтор — то же; занятому — отказ', async () => {
    const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
    const H = await newHouse(spots[4][0]);
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = String(H.userId);
    try {
      const bot = createFakeBot();
      const movement = createMovementService({ database, clock });
      registerSlimeHandlers(bot, { database, movement, activity });
      registerAdminHandlers(bot, { database });
      const ctx = createCtx(H.userId);
      ctx.match = 'x';
      await bot.sendCommand(ctx, 'admin_manor_hut', '/admin_manor_hut x');
      expect(ctx.out.replies.at(-1).text).toContain('Синтаксис: /admin_manor_hut');
      ctx.match = '';

      await bot.sendCommand(ctx, 'admin_manor_hut');
      expect(ctx.out.replies.at(-1).text).toContain('Усадьба и шалаш рода стоят на клетке');
      const { rows } = await database.query(
        "SELECT kind, q, r, status FROM buildings WHERE house_id = $1 AND status NOT IN ('ruined', 'cancelled') ORDER BY kind", [H.houseId]
      );
      expect(rows.map((b) => `${b.kind}:${b.status}`)).toEqual(['hut:active', 'manor:active']);
      expect([rows[0].q, rows[0].r]).toEqual([rows[1].q, rows[1].r]);
      const s = await players.getSlime(database, H.slime.id);
      expect([s.q, s.r]).toEqual([rows[1].q, rows[1].r]);
      expect((await houseService.storagesHere(database, s)).map((b) => b.kind)).toEqual(['hut', 'manor']);

      // Повтор — ничего нового.
      await bot.sendCommand(ctx, 'admin_manor_hut');
      const { rows: again } = await database.query(
        "SELECT id FROM buildings WHERE house_id = $1 AND status NOT IN ('ruined', 'cancelled')", [H.houseId]
      );
      expect(again).toHaveLength(2);

      // Занятый слайм — отказ, не двигаем.
      await database.query('UPDATE slimes SET activity = $2 WHERE id = $1', [H.slime.id, JSON.stringify({ type: 'gather' })]);
      await bot.sendCommand(ctx, 'admin_manor_hut');
      expect(ctx.out.replies.at(-1).text).toContain('Слайм занят');
      await database.query('UPDATE slimes SET activity = NULL WHERE id = $1', [H.slime.id]);

      // Не админу — молчание.
      const O = await newHouse(spots[4][0]);
      const octx = createCtx(O.userId);
      await bot.sendCommand(octx, 'admin_manor_hut');
      expect(octx.out.replies).toHaveLength(0);
    } finally {
      process.env.ADMIN_IDS = prevAdmins ?? '';
    }
  });

  test('/admin_storage_fill: склад усадьбы — 40 стопок, листается, кнопки внизу на месте; повтор — то же; без усадьбы — отказ; не админу — тишина', async () => {
    const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
    const H = await newHouse(spots[4][0]);
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = String(H.userId);
    try {
      const bot = createFakeBot();
      const movement = createMovementService({ database, clock });
      const screen = registerSlimeHandlers(bot, { database, movement, activity });
      registerAdminHandlers(bot, { database });
      registerBuildingHandlers(bot, { database, activity, ...screen });
      const ctx = createCtx(H.userId);
      ctx.match = 'x';
      await bot.sendCommand(ctx, 'admin_storage_fill', '/admin_storage_fill x');
      expect(ctx.out.replies.at(-1).text).toContain('Синтаксис: /admin_storage_fill');
      ctx.match = '';
      await bot.sendCommand(ctx, 'admin_storage_fill');
      expect(ctx.out.replies.at(-1).text).toContain('нет усадьбы');

      await bot.sendCommand(ctx, 'admin_manor_hut');
      await items.addToInventory(database, H.slime.id, { typeKey: 'wood', quantity: 3 });
      for (let i = 0; i < 2; i++) {
        await bot.sendCommand(ctx, 'admin_storage_fill');
        expect(ctx.out.replies.at(-1).text).toContain('40 стопок по ×5, всего строк на складе: 40');
      }
      const manor = (await database.query("SELECT id FROM buildings WHERE house_id = $1 AND kind = 'manor' AND status = 'active'", [H.houseId])).rows[0];
      expect((await houseService.listStorage(database, manor.id)).every((it) => it.quantity === 5)).toBe(true);
      expect((await items.countByType(database, H.slime.id)).wood).toBe(3); // сумку не трогает

      await bot.sendCallback(ctx, `h:st:${manor.id}`);
      const kb = buttons(ctx.out.edits.at(-1).extra);
      expect(kb.length).toBeLessThanOrEqual(100);
      expect(kb).toEqual(expect.arrayContaining([`h:pt:${manor.id}`, 'm:items', `h:bd:${manor.id}`, `h:st:${manor.id}:1`]));

      const O = await newHouse(spots[4][0]);
      const octx = createCtx(O.userId);
      await bot.sendCommand(octx, 'admin_storage_fill');
      expect(octx.out.replies).toHaveLength(0);
    } finally {
      process.env.ADMIN_IDS = prevAdmins ?? '';
    }
  });
});
