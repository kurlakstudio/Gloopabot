'use strict';

// «🏘 Владения рода» (GDD §8.7): обзор построек рода издалека, склад издалека, «Назад» и
// «Идти сюда» на карточке. Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerBuildingHandlers } = require('../../src/handlers/building-handlers');
const { registerLandHandlers } = require('../../src/handlers/land-handlers');
const { registerHoldingsHandlers } = require('../../src/handlers/holdings-handlers');
const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
const hex = require('../../src/sim/hex');
const { ensurePlayer } = require('../../src/services/playerService');
const jobService = require('../../src/services/jobService');
const houseService = require('../../src/services/houseService');
const jobsRepo = require('../../src/repositories/jobs');
const inspirationRepo = require('../../src/repositories/inspiration');
const items = require('../../src/repositories/items');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const world = require('../../src/repositories/world');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const HOUR = 60 * 60 * 1000;

describeDb('владения рода (PostgreSQL)', () => {
  let cells; // по клетке с разных территорий
  let bot;
  let nextUser = 41000;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, slime_perks, outbox, journal_entries, buildings, slimes, houses,
      scheduled_events, cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    const { rows } = await database.query(`SELECT DISTINCT ON (c.territory_id) c.q, c.r, c.territory_id
      FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND c.terrain IN ('field', 'meadow') ORDER BY c.territory_id, c.q, c.r LIMIT 4`);
    cells = rows;
    const clock = createFakeClock(NEUTRAL_TIME);
    bot = createFakeBot();
    const activity = createActivityService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    registerLandHandlers(bot, { database, activity, ...screen });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    registerHoldingsHandlers(bot, { database, ...screen });
    registerAdminHandlers(bot, { database });
  });

  // Одна постройка на клетке: у каждого теста — чистая земля.
  beforeEach(async () => {
    await database.query('TRUNCATE jobs, job_applications, buildings RESTART IDENTITY CASCADE');
    await database.query('DELETE FROM roads');
    await database.query("DELETE FROM items WHERE container_type = 'storage'"); // id построек начинаются заново
  });

  afterAll(async () => {
    await database.close();
  });

  async function newSlime(cell) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3, inspired_until = $4 WHERE id = $1',
      [slime.id, cell.q, cell.r, new Date(Date.now() + 24 * HOUR)]);
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  const put = (storageId, typeKey, quantity) => database.query(
    "INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ($1, $2, 3, 'storage', $3)", [typeKey, quantity, storageId]
  );
  async function building(owner, kind, cell, status = 'active') {
    const b = await land.createBuilding(database, { territoryId: cell.territory_id, q: cell.q, r: cell.r, kind, houseId: owner.house_id });
    if (status !== 'site') await land.setStatus(database, b.id, status, { completedAt: new Date(), durability: 300 });
    return land.getBuilding(database, b.id);
  }

  test('обзор: постройки по территориям, что требует внимания, работники, склады, запас рода', async () => {
    const owner = await newSlime(cells[0]);
    const smithy = await building(owner, 'smithy', cells[0]);
    const storage = await building(owner, 'storage', cells[1]);
    const site = await building(owner, 'tavern', cells[2], 'site');
    const farm = await building(owner, 'farm', cells[3], 'neglected');
    await put(storage.id, 'wood', 7);
    await inspirationRepo.addStock(database, owner.house_id, 'coin_copper', 30);
    const job = await database.transaction((db) => jobService.openVacancy(db, owner, smithy.id));
    const other = await newSlime(cells[0]);
    await jobsRepo.createApplication(database, { jobId: job.id, slimeId: other.id, now: new Date() });

    // Кнопка — в 🟢 Слайме.
    const ctx = createCtx(owner.userId);
    await bot.sendCallback(ctx, 'm:slime');
    const scr = ctx.out.edits.at(-1) || ctx.out.replies.at(-1);
    expect(buttons(scr.extra)).toContain('ho:o');

    await bot.sendCallback(ctx, 'ho:o');
    const { text, extra } = ctx.out.edits.at(-1);
    expect(text).toContain('🏘 <b>Владения рода');
    expect(text).toContain('🏚 запустение — 1');
    expect(text).toContain('🧱 стройки без материалов — 1');
    expect(text).toContain('📋 заявки на работу — 1');
    // Кузница, склад и ферма в запустении; стройка таверны не в счёт.
    const { BUILDINGS: B } = require('../../src/constants/buildings');
    const wood = ['smithy', 'storage', 'farm'].reduce((s, k) => s + (B[k].upkeep?.wood || 0), 0);
    expect(text).toContain(`🧾 <b>Содержание владений в неделю:</b> 🪵 Древесина ×${wood}`); // без дорог — как раньше, без их числа
    expect(text).toContain('🏠 Кузница');
    expect(text).toContain('здесь');
    expect(text).toContain('📋 Кузнец: вакансия · заявок 1');
    expect(text).toMatch(/🏗 Таверна — стройка 0 % .* · 🧱 нет материалов/);
    expect(text).toContain('🏚 Ферма — запустение');
    expect(text).toContain('• Склад (');
    expect(text).toContain('1/60 видов');
    expect(text).toContain('🏦 Казна рода: 🪙 Медная монета ×30');
    expect(buttons(extra)).toEqual(expect.arrayContaining([
      `h:bd:${smithy.id}`, `h:bd:${storage.id}`, `h:bd:${farm.id}`, `l:s:${site.id}`, `ho:s:${storage.id}`, 'm:slime'
    ]));
  });

  test('склад издалека — только смотреть и «Идти сюда»; на месте — «Взять / положить»; чужой — нельзя', async () => {
    const owner = await newSlime(cells[0]);
    const storage = await building(owner, 'storage', cells[1]);
    await put(storage.id, 'stone', 4);
    const ctx = createCtx(owner.userId);
    await bot.sendCallback(ctx, `ho:s:${storage.id}`);
    let scr = ctx.out.edits.at(-1);
    expect(scr.text).toContain('Камень');
    expect(scr.text).toContain('×4');
    expect(scr.text).toContain('только на месте');
    expect(buttons(scr.extra)).toEqual([`ho:d:${storage.id}`, `ho:a:${storage.id}`, `s:goto:b:${storage.id}`, 'ho:o']);

    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [owner.id, cells[1].q, cells[1].r]);
    await bot.sendCallback(ctx, `ho:s:${storage.id}`);
    scr = ctx.out.edits.at(-1);
    expect(buttons(scr.extra)).toEqual([`ho:d:${storage.id}`, `ho:a:${storage.id}`, `h:st:${storage.id}`, 'ho:o']);

    const stranger = await newSlime(cells[1]);
    const sctx = createCtx(stranger.userId);
    await bot.sendCallback(sctx, `ho:s:${storage.id}`);
    expect(sctx.out.answers.at(-1)).toMatchObject({ show_alert: true });
    expect(sctx.out.edits).toHaveLength(0);
  });

  test('P5: выбросить со склада издалека — часть и всё; чужой не может; пока грабят — нельзя', async () => {
    const owner = await newSlime(cells[0]);
    const storage = await building(owner, 'storage', cells[1]);
    await put(storage.id, 'herbs', 30);
    const { rows: [it] } = await database.query("SELECT id FROM items WHERE container_type = 'storage' AND container_id = $1", [storage.id]);
    const left = async () => (await database.query('SELECT quantity FROM items WHERE id = $1', [it.id])).rows[0]?.quantity ?? 0;
    const ctx = createCtx(owner.userId);
    await bot.sendCallback(ctx, `ho:d:${storage.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).toEqual([`ho:dq:${storage.id}:${it.id}`, `ho:s:${storage.id}`]);
    await bot.sendCallback(ctx, `ho:dq:${storage.id}:${it.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).toEqual([...[1, 10, 'all'].map((n) => `ho:dx:${storage.id}:${it.id}:${n}`), `ho:d:${storage.id}`]);
    await bot.sendCallback(ctx, `ho:dx:${storage.id}:${it.id}:10`);
    expect(await left()).toBe(20);

    const stranger = await newSlime(cells[1]);
    const sctx = createCtx(stranger.userId);
    await bot.sendCallback(sctx, `ho:dx:${storage.id}:${it.id}:all`);
    expect(sctx.out.answers.at(-1)).toMatchObject({ show_alert: true });
    expect(await left()).toBe(20);

    const raid = jest.spyOn(require('../../src/services/intruderService'), 'raidersOf').mockResolvedValue(new Map([[storage.id, {}]]));
    await bot.sendCallback(ctx, `ho:dx:${storage.id}:${it.id}:all`);
    raid.mockRestore();
    expect(ctx.out.answers.at(-1)).toMatchObject({ show_alert: true, text: expect.stringContaining('грабят') });
    expect(await left()).toBe(20);

    await bot.sendCallback(ctx, `ho:dx:${storage.id}:${it.id}:all`);
    expect(await left()).toBe(0);
    const { rows } = await database.query("SELECT params FROM journal_entries WHERE slime_id = $1 AND type = 'item.dropped' ORDER BY id", [owner.id]);
    expect(rows.map((r) => r.params)).toEqual([{ item: 'herbs', quantity: 10 }, { item: 'herbs', quantity: 20 }]);
  });

  test('P5: «Что принимать» — выключенное не кладут, «Положить всё» пропускает; доход приходит; чужой не переключит', async () => {
    const owner = await newSlime(cells[1]);
    const storage = await building(owner, 'storage', cells[1]);
    const refused = async () => (await database.query('SELECT refused FROM buildings WHERE id = $1', [storage.id])).rows[0].refused;
    const ctx = createCtx(owner.userId);
    await bot.sendCallback(ctx, `ho:a:${storage.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain(`ho:at:${storage.id}:herbs`);
    await bot.sendCallback(ctx, `ho:at:${storage.id}:herbs`);
    expect(await refused()).toEqual(['herbs']);
    await bot.sendCallback(ctx, `ho:at:${storage.id}:club`); // снаряжение не переключается
    expect(await refused()).toEqual(['herbs']);
    const stranger = await newSlime(cells[1]);
    await bot.sendCallback(createCtx(stranger.userId), `ho:at:${storage.id}:wood`);
    expect(await refused()).toEqual(['herbs']);

    await items.addToInventory(database, owner.id, { typeKey: 'herbs', quantity: 5, quality: 3 });
    await items.addToInventory(database, owner.id, { typeKey: 'stone', quantity: 2, quality: 3 });
    const herbs = (await items.listInventory(database, owner.id)).find((i) => i.type_key === 'herbs');
    await expect(database.transaction((db) => houseService.putToStorage(db, owner, herbs.id, 1))).rejects.toMatchObject({ code: 'refused' });
    await bot.sendCallback(ctx, `h:pa:all:${storage.id}`);
    const stored = async () => Object.fromEntries((await houseService.listStorage(database, storage.id)).map((i) => [i.type_key, i.quantity]));
    expect(await stored()).toMatchObject({ stone: 2 });
    expect(await stored()).not.toHaveProperty('herbs');
    expect((await houseService.storageOn(database, owner.house_id, cells[1].territory_id, 'herbs')).id).toBe(storage.id); // доход не теряется

    await bot.sendCallback(ctx, `ho:at:${storage.id}:herbs`);
    expect(await refused()).toEqual([]);
  });

  test('карточка своей постройки издалека: «Что на складе», «Идти сюда», «Назад» — во «Владения»; рядом — в «Землю»', async () => {
    const owner = await newSlime(cells[0]);
    const storage = await building(owner, 'storage', cells[1]);
    const smithy = await building(owner, 'smithy', cells[0]);
    const site = await building(owner, 'tavern', cells[2], 'site');
    const ctx = createCtx(owner.userId);

    await bot.sendCallback(ctx, `h:bd:${storage.id}`);
    let kb = buttons(ctx.out.edits.at(-1).extra);
    expect(kb).toEqual(expect.arrayContaining([`ho:s:${storage.id}`, `s:goto:b:${storage.id}`]));
    expect(kb).not.toContain(`h:st:${storage.id}`);
    expect(kb.at(-1)).toBe('ho:o');

    await bot.sendCallback(ctx, `l:s:${site.id}`);
    kb = buttons(ctx.out.edits.at(-1).extra);
    expect(kb).toContain(`s:goto:b:${site.id}`);
    expect(kb).not.toContain(`l:dl:${site.id}`); // сдать — только на месте
    expect(kb.at(-1)).toBe('ho:o');

    // Регрессия: постройка на территории слайма — «Назад» в «Землю», без «Идти сюда».
    await bot.sendCallback(ctx, `h:bd:${smithy.id}`);
    kb = buttons(ctx.out.edits.at(-1).extra);
    expect(kb).not.toContain(`s:goto:b:${smithy.id}`);
    expect(kb.at(-1)).toBe('l:open');

    // На месте склада — прежняя кнопка «Склад рода» (h:st:<id>).
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [owner.id, cells[1].q, cells[1].r]);
    await bot.sendCallback(ctx, `h:bd:${storage.id}`);
    kb = buttons(ctx.out.edits.at(-1).extra);
    expect(kb).toContain(`h:st:${storage.id}`);
    expect(kb.at(-1)).toBe('l:open');
  });

  // Снос постройки (GDD §3.9.7): «🧱 Снести» в карточке → подтверждение → снесено; склад и половина
  // цены — роду; жильцы без ночлега; усадьбу не снести; чужое — нельзя.
  test('снос: склад с вещами — вещи и 50 % цены на свой склад территории, нет — слайму в сумку (GDD §4.4.2); ночлег снят; усадьба без кнопки; чужому — отказ', async () => {
    const owner = await newSlime(cells[0]);
    const manor = await building(owner, 'manor', cells[0]);
    const hut = await building(owner, 'hut', cells[1]);
    await put(hut.id, 'berries', 4);
    await database.query('INSERT INTO shelters (slime_id, building_id, paid_until) VALUES ($1, $2, NULL)', [owner.id, hut.id]);
    const ctx = createCtx(owner.userId);

    await bot.sendCallback(ctx, `h:bd:${manor.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).not.toContain(`h:dm:${manor.id}`);
    await bot.sendCallback(ctx, `h:bd:${hut.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain(`h:dm:${hut.id}`);

    await bot.sendCallback(ctx, `h:dm:${hut.id}`);
    const confirm = ctx.out.edits.at(-1);
    expect(confirm.text).toContain('нельзя отменить');
    expect(confirm.text).toContain('Травы ×15'); // шалаш — 30 трав, вернётся половина
    expect(confirm.text).toContain('уйдут на твой склад');
    expect(buttons(confirm.extra)).toEqual([`h:dmok:${hut.id}`, `h:bd:${hut.id}`]);

    const stranger = await newSlime(cells[1]);
    const sctx = createCtx(stranger.userId);
    await bot.sendCallback(sctx, `h:dmok:${hut.id}`);
    expect(sctx.out.answers.at(-1).text).toBe('Сносить можно только постройки своего рода.');

    await bot.sendCallback(ctx, `h:dmok:${hut.id}`);
    expect(ctx.out.edits.at(-1).text).toContain('Снесено: Шалаш. Роду вернулось: 🌿 Травы ×15');
    expect((await land.getBuilding(database, hut.id)).status).toBe('ruined');
    // Другого своего склада на территории шалаша нет — вещи выбранному (первому) слайму; в казну вещи не идут.
    const bag = await items.countByType(database, owner.id);
    expect(bag).toMatchObject({ berries: 4, herbs: 15 });
    expect((await inspirationRepo.listStock(database, owner.house_id)).filter((x) => ['berries', 'herbs'].includes(x.type_key))).toEqual([]);
    expect((await database.query('SELECT 1 FROM shelters WHERE building_id = $1', [hut.id])).rows).toHaveLength(0);
    expect((await database.query("SELECT 1 FROM items WHERE container_type = 'storage' AND container_id = $1", [hut.id])).rows).toHaveLength(0);
    const { rows: journal } = await database.query("SELECT params FROM journal_entries WHERE type = 'build.demolished' AND house_id = $1", [owner.house_id]);
    expect(journal).toEqual([{ params: { kind: 'hut', territoryId: cells[1].territory_id } }]);

    await bot.sendCallback(ctx, `h:dmok:${hut.id}`);
    expect(ctx.out.answers.at(-1).text).toBe('Постройки уже нет.');
    await bot.sendCallback(ctx, `h:dmok:${manor.id}`);
    expect(ctx.out.answers.at(-1).text).toContain('Усадьбу и ратушу снести нельзя');
  });

  test('род без построек — подсказка, куда идти строить', async () => {
    const owner = await newSlime(cells[0]);
    const ctx = createCtx(owner.userId);
    await bot.sendCallback(ctx, 'ho:o');
    const { text, extra } = ctx.out.edits.at(-1);
    expect(text).toContain('У рода пока нет построек');
    expect(buttons(extra)).toEqual(['m:slime']);
  });

  // Баг владельца 2027-01-02: 1 камень за дорогу в неделю списывается, а во «Владениях» не был виден.
  const addRoad = async (houseId, from, dir, status = 'active') => {
    const to = hex.neighbor(from.q, from.r, dir);
    const road = await require('../../src/repositories/roads').createRoad(database, from, to, houseId);
    if (status !== 'active') await database.query('UPDATE roads SET status = $2 WHERE id = $1', [road.id, status]);
  };

  test('содержание: действующие дороги рода — по 1 камню вместе с постройками; разрушенные и чужие — нет (GDD §8.7)', async () => {
    const owner = await newSlime(cells[0]);
    const stranger = await newSlime(cells[1]);
    await building(owner, 'smithy', cells[0]);
    const [d1, d2, d3] = hex.DIRECTION_KEYS;
    await addRoad(owner.house_id, cells[0], d1);
    await addRoad(owner.house_id, cells[0], d2);
    await addRoad(owner.house_id, cells[0], d3, 'broken');
    await addRoad(stranger.house_id, cells[1], d1);
    const { BUILDINGS: B } = require('../../src/constants/buildings');
    const { ROADS } = require('../../src/constants/roads');
    const ctx = createCtx(owner.userId);
    await bot.sendCallback(ctx, 'ho:o');
    const { text } = ctx.out.edits.at(-1);
    expect(ROADS.upkeep).toEqual({ stone: 1 });
    expect(text).toContain(`🧾 <b>Содержание владений в неделю</b> (🛤 дорог: 2): 🪵 Древесина ×${B.smithy.upkeep.wood}, 🪨 Камень ×2`);
  });

  test('у рода одни дороги — «нет построек» и строка содержания с камнем', async () => {
    const owner = await newSlime(cells[0]);
    await addRoad(owner.house_id, cells[0], hex.DIRECTION_KEYS[0]);
    const ctx = createCtx(owner.userId);
    await bot.sendCallback(ctx, 'ho:o');
    const { text } = ctx.out.edits.at(-1);
    expect(text).toContain('У рода пока нет построек');
    expect(text).toContain('🧾 <b>Содержание владений в неделю</b> (🛤 дорог: 1): 🪨 Камень ×1');
  });

  test('/admin_road: роду выбранного слайма дорога от его клетки; повтор — «уже»; с аргументом — синтаксис; не админу — тишина', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    const owner = await newSlime(cells[0]);
    process.env.ADMIN_IDS = String(owner.userId);
    try {
      const admin = createCtx(owner.userId);
      admin.match = 'x';
      await bot.sendCommand(admin, 'admin_road');
      expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_road');
      admin.match = '';
      await bot.sendCommand(admin, 'admin_road');
      expect(admin.out.replies.pop().text).toMatch(/^🛤 Роду выбранного слайма — дорога к клетке \(-?\d+, -?\d+\)\. Действующих дорог у рода: 1\./);
      await bot.sendCommand(admin, 'admin_road');
      expect(admin.out.replies.pop().text).toMatch(/^🛤 У рода уже есть дорога от этой клетки .* Действующих дорог у рода: 1\.$/);
      const { rows } = await database.query('SELECT house_id, status FROM roads');
      expect(rows).toEqual([{ house_id: owner.house_id, status: 'active' }]);

      const other = await newSlime(cells[1]);
      const stranger = createCtx(other.userId);
      stranger.match = '';
      await bot.sendCommand(stranger, 'admin_road');
      expect(stranger.out.replies).toHaveLength(0);
      expect((await database.query('SELECT count(*)::int AS n FROM roads')).rows[0].n).toBe(1);
    } finally {
      if (prevAdmins === undefined) delete process.env.ADMIN_IDS; else process.env.ADMIN_IDS = prevAdmins;
    }
  });
});
