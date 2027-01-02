// Перерабатывающие постройки (GDD §3.9.9): стройка, уничтоженный ресурс, загрязнение, плавильщик, склад.
// Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createCombatService } = require('../../src/services/combatService');
const { createScheduler } = require('../../src/worker/scheduler');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx } = require('../utils/fake-bot');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerBuildingHandlers } = require('../../src/handlers/building-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const { renderMessage } = require('../../src/worker/sender');
const houseService = require('../../src/services/houseService');
const landService = require('../../src/services/landService');
const jobService = require('../../src/services/jobService');
const worldService = require('../../src/services/worldService');
const demolishService = require('../../src/services/demolishService');
const items = require('../../src/repositories/items');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const reserves = require('../../src/repositories/reserves');
const world = require('../../src/repositories/world');
const neighbourhood = require('../../src/repositories/neighbourhood');
const gathering = require('../../src/sim/gathering');
const { createMapPhotoService } = require('../../src/services/mapPhotoService');
const { describeNeighbourhood } = require('../../src/handlers/map-describe');
const { translate } = require('../../src/locales');
const hex = require('../../src/sim/hex');
const { JOBS } = require('../../src/constants/jobs');
const { GAME, RESERVE_PER_CELL } = require('../../src/constants/world');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const HOUR = 60 * 60 * 1000;

describeDb('перерабатывающие постройки (PostgreSQL)', () => {
  const prevMode = process.env.INSPIRATION_MODE;
  const tx = (fn) => database.transaction(fn);
  let nextUser = 63000;
  let hills; // холмы разных ничьих территорий
  let bot;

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
    // На территории больше одного холма: после потери одной клетки запас ещё есть.
    ({ rows: hills } = await database.query(`SELECT DISTINCT ON (c.territory_id) c.q, c.r, c.territory_id FROM cells c
      JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND t.owner_house_id IS NULL AND c.terrain = 'hill'
        AND (SELECT count(*) FROM cells x WHERE x.territory_id = c.territory_id AND x.terrain = 'hill') > 1
      ORDER BY c.territory_id, c.q, c.r LIMIT 14`));
    const clock = createFakeClock(NEUTRAL_TIME);
    bot = createFakeBot();
    const activity = createActivityService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    registerBuildingHandlers(bot, { database, activity, ...screen });
  });

  afterAll(async () => {
    if (prevMode !== undefined) process.env.INSPIRATION_MODE = prevMode;
    await database.close();
  });

  async function newSlime(cell) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3, inspired_until = $4 WHERE id = $1', [slime.id, cell.q, cell.r, new Date(Date.now() + 24 * HOUR)]);
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  const outbox = async (chatId) => (await database.query('SELECT payload FROM outbox WHERE chat_id = $1 ORDER BY id', [chatId])).rows.map((r) => r.payload);
  const reserveRow = async (cell, resource) => (await database.query('SELECT amount, max FROM territory_reserves WHERE territory_id = $1 AND resource = $2', [cell.territory_id, resource])).rows[0];
  const storageOf = async (b) => Object.fromEntries((await database.query(
    "SELECT type_key, sum(quantity)::int AS n FROM items WHERE container_type = 'storage' AND container_id = $1 GROUP BY type_key", [b.id])).rows.map((r) => [r.type_key, r.n]));
  /** Владелец земли с готовой плавильней на клетке. */
  async function withSmelter(cell, kind = 'smelter') {
    const owner = await newSlime(cell);
    await land.setOwner(database, cell.territory_id, owner.house_id, new Date());
    const site = await tx((db) => landService.startSite(db, owner, kind));
    await tx((db) => landService.completeBuilding(db, site, new Date()));
    return { owner, b: await land.getBuilding(database, site.id) };
  }

  test('ставится на любой своей местности; на чужой и ничьей — нет', async () => {
    const { rows } = await database.query(`SELECT DISTINCT ON (c.terrain) c.q, c.r, c.terrain, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND t.owner_house_id IS NULL AND c.terrain IN ('field', 'meadow', 'grove') ORDER BY c.terrain, c.territory_id DESC`);
    expect(rows.length).toBe(3);
    for (const cell of rows) {
      const owner = await newSlime(cell);
      await database.query('UPDATE territories SET owner_house_id = NULL WHERE id = $1', [cell.territory_id]);
      await expect(tx((db) => landService.startSite(db, owner, 'smelter'))).rejects.toMatchObject({ code: 'not_owner' });
      await land.setOwner(database, cell.territory_id, owner.house_id, new Date());
      const site = await tx((db) => landService.startSite(db, owner, 'smelter'));
      expect(site).toMatchObject({ kind: 'smelter', status: 'site' });
      expect((await world.getCellInfo(database, cell.q, cell.r)).pollution).toEqual({}); // стройка не загрязняет
      await database.query('DELETE FROM buildings WHERE id = $1', [site.id]);
      await database.query('UPDATE territories SET owner_house_id = NULL WHERE id = $1', [cell.territory_id]);
    }
  });

  test('истощённый запас закладке и достройке не мешает', async () => {
    const cell = hills[7];
    for (const resource of ['stone', 'copper_ore']) {
      await tx((db) => reserves.lockReserve(db, cell.territory_id, resource));
      await reserves.setReserve(database, cell.territory_id, resource, 0, { depletedAt: new Date() });
    }
    for (const kind of ['smelter', 'potter_workshop']) {
      const { owner, b } = await withSmelter(cell, kind);
      expect(b).toMatchObject({ kind, status: 'active', house_id: owner.house_id });
      await database.query('DELETE FROM buildings WHERE id = $1', [b.id]);
    }
  });

  test('готова — губит один ресурс клетки навсегда, запас территории меньше на норму клетки; снос не возвращает', async () => {
    const cell = hills[0];
    const before = { stone: (await tx((db) => reserves.lockReserve(db, cell.territory_id, 'stone'))).max, copper_ore: (await tx((db) => reserves.lockReserve(db, cell.territory_id, 'copper_ore'))).max };
    const { owner, b } = await withSmelter(cell);
    const { spoiled } = await world.getCellInfo(database, cell.q, cell.r);
    expect(spoiled).toHaveLength(1);
    const [lost] = spoiled;
    const kept = lost === 'stone' ? 'copper_ore' : 'stone';
    const less = before[lost] - RESERVE_PER_CELL[lost];
    expect(await reserveRow(cell, lost)).toEqual({ amount: less, max: less });
    expect(await reserveRow(cell, kept)).toEqual({ amount: before[kept], max: before[kept] });
    const msg = (await outbox(owner.userId)).find((p) => p.key === 'build.done_spoiled');
    expect(msg.keys).toEqual({ kind: 'building.smelter', resource: `item.${lost}` });
    expect(renderMessage(msg, 'ru')).toContain('навсегда уничтожен ресурс');

    const activity = createActivityService({ database, clock: createFakeClock(NEUTRAL_TIME) });
    await expect(activity.startGather(owner.id, lost)).rejects.toMatchObject({ code: 'not_here' });
    // Экран постройки: что погубила и чем грозит.
    const ctx = createCtx(owner.userId);
    await bot.sendCallback(ctx, `h:bd:${b.id}`);
    const text = ctx.out.edits.at(-1).text;
    expect(text).toContain('Уничтожено на клетке навсегда');
    expect(text).toContain('25 %');

    await tx((db) => demolishService.demolish(db, owner, b.id));
    const after = await world.getCellInfo(database, cell.q, cell.r);
    expect(after).toMatchObject({ spoiled: [lost], pollution: {} });
    expect((await tx((db) => reserves.lockReserve(db, cell.territory_id, lost))).max).toBe(less);
    // Добывающую под погубленный ресурс не поставить, под живой — можно.
    const kindOf = { stone: 'quarry', copper_ore: 'copper_mine' };
    await expect(tx((db) => landService.startSite(db, owner, kindOf[lost]))).rejects.toMatchObject({ code: 'spoiled' });
    const site = await tx((db) => landService.startSite(db, owner, kindOf[kept]));
    expect(site.kind).toBe(kindOf[kept]);
    await database.query('DELETE FROM buildings WHERE id = $1', [site.id]);
    // Вторая плавильня на той же клетке губит второй ресурс, третьей губить нечего.
    const b2 = { territory_id: cell.territory_id, q: cell.q, r: cell.r };
    expect(await tx((db) => worldService.spoilBy(db, b2))).toBe(kept);
    expect(await tx((db) => worldService.spoilBy(db, b2))).toBeNull();
  });

  test('последняя клетка ресурса — запаса больше нет, остальное живёт', async () => {
    const cell = hills[1];
    const { rows: all } = await database.query("SELECT q, r FROM cells WHERE territory_id = $1 AND terrain IN ('hill', 'foothill')", [cell.territory_id]);
    for (const res of ['stone', 'copper_ore']) await tx((db) => reserves.lockReserve(db, cell.territory_id, res));
    for (const c of all) await tx((db) => reserves.spoilCell(db, { territoryId: cell.territory_id, ...c, resource: 'stone' }));
    expect(await reserveRow(cell, 'stone')).toBeUndefined();
    expect((await reserves.listReserves(database, cell.territory_id)).map((r) => r.resource)).not.toContain('stone');
    expect((await reserves.listReserves(database, cell.territory_id)).map((r) => r.resource)).toContain('copper_ore');
  });

  test('загрязнение: радиус 1, только действующая; доли складываются; карта видит то же', async () => {
    const cell = hills[2];
    const { owner, b } = await withSmelter(cell);
    const around = await neighbourhood.listCellsAround(database, cell.q, cell.r, 2);
    for (const c of around) {
      const want = hex.distance(c, cell) <= 1 ? { soot_imp: 0.25 } : {};
      expect([c.q, c.r, c.pollution]).toEqual([c.q, c.r, want]);
    }
    const next = around.find((c) => hex.distance(c, cell) === 1);
    // Картинка карты: копотник — рядом со зверем на загрязнённых клетках; погубленного ресурса на клетке нет.
    const scene = await createMapPhotoService({ now: () => NEUTRAL_TIME }).sceneFor(database, owner, 'ru');
    const imps = scene.tiles.filter((t) => t.objects.some((o) => o.asset === 'monsters/soot_imp'));
    expect(imps.length).toBeGreaterThan(0);
    for (const t of imps) expect(hex.distance(t, cell)).toBeLessThanOrEqual(1);
    const [lost] = (await world.getCellInfo(database, cell.q, cell.r)).spoiled;
    const own = scene.tiles.find((t) => t.q === cell.q && t.r === cell.r);
    expect(JSON.stringify(own.objects)).toContain('buildings/smelter');
    expect(JSON.stringify({ ...own, _cell: null })).not.toContain(`resources/${lost}`);
    // Режим для незрячих — теми же словами.
    const words = (await describeNeighbourhood(database, owner, { t: (k, p) => translate('ru', k, p), lang: 'ru', now: NEUTRAL_TIME })).join('\n');
    expect(words).toContain('Копотник');
    const second = await land.createBuilding(database, { territoryId: next.territory_id ?? cell.territory_id, q: next.q, r: next.r, kind: 'smelter', houseId: owner.house_id });
    await land.setStatus(database, second.id, 'active', { completedAt: new Date(), durability: 300 });
    expect((await world.getCellInfo(database, cell.q, cell.r)).pollution).toEqual({ soot_imp: 0.5 });
    // Гончарная рядом — свой монстр отдельной долей.
    await database.query("UPDATE buildings SET kind = 'potter_workshop' WHERE id = $1", [second.id]);
    expect((await world.getCellInfo(database, cell.q, cell.r)).pollution).toEqual({ soot_imp: 0.25, mudling: 0.25 });
    await land.setStatus(database, second.id, 'neglected');
    expect((await world.getCellInfo(database, cell.q, cell.r)).pollution).toEqual({ soot_imp: 0.25 });
    await land.setStatus(database, b.id, 'neglected');
    expect((await world.getCellInfo(database, cell.q, cell.r)).pollution).toEqual({});
  });

  test('охота рядом: копотник без добычи, запас дичи не тронут; без загрязнения — дичь', async () => {
    const { rows: [cell] } = await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND t.owner_house_id IS NULL AND c.terrain = 'meadow' ORDER BY c.territory_id DESC, c.q LIMIT 1`);
    const combat = createCombatService({ database, clock: createFakeClock(NEUTRAL_TIME), rng: { next: () => 0.1 } });
    const clean = await newSlime(cell);
    expect((await combat.startHunt(clean.id)).activity.monster).not.toBe('soot_imp');
    await withSmelter(cell);
    const s = await newSlime(cell);
    const game = await reserveRow(cell, GAME.resource);
    const r = await combat.startHunt(s.id);
    expect(r.activity.monster).toBe('soot_imp');
    await database.query("UPDATE slimes SET activity = jsonb_set(activity, '{monster_hp}', '1') WHERE id = $1", [s.id]);
    let end = await combat.act(s.id, 'melee');
    for (let i = 0; i < 10 && end.outcome === 'continue'; i++) end = await combat.act(s.id, i % 2 ? 'melee' : 'ranged');
    expect(end).toMatchObject({ outcome: 'win', loot: [] });
    expect(await reserveRow(cell, GAME.resource)).toEqual(game);
    expect(Number((await items.getSkill(database, s.id, 'hunting')).practice)).toBeGreaterThan(0);
  });

  describe('плавильщик', () => {
    let clock; let activity; let scheduler; let next;
    beforeEach(async () => {
      await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL');
      await database.query('DELETE FROM scheduled_events'); // бои прошлых тестов
      next = 0.1;
      clock = createFakeClock(new Date());
      activity = createActivityService({ database, clock, rngFor: () => ({ next: () => next }) });
      scheduler = createScheduler({
        database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
        handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, 'slime.think': async () => 'done' }
      });
    });
    async function hired(cell, raw, kind = 'smelter') {
      const { owner, b } = await withSmelter(cell, kind);
      const job = await tx((db) => jobService.openVacancy(db, owner, b.id));
      const w = await newSlime(cell);
      const app = await tx((db) => jobService.apply(db, w, job.id, clock.now()));
      await tx((db) => jobService.decide(db, owner, app.id, true, clock.now()));
      await database.query('DELETE FROM outbox');
      for (const [typeKey, quantity] of Object.entries(raw)) {
        await items.addToInventory(database, owner.id, { typeKey, quantity });
        const it = (await items.listInventory(database, owner.id)).find((i) => i.type_key === typeKey);
        await tx((db) => houseService.putToStorage(db, owner, it.id, quantity, b.id));
      }
      return { owner, b, w };
    }
    async function shift(w) {
      await activity.startShift(w.id);
      for (let m = 0; m < JOBS.shiftMinutes; m += 60) {
        clock.advance(HOUR);
        while (await scheduler.runOnce()) { /* события */ }
      }
      const msg = (await outbox(w.userId)).find((m) => m.lines); // итог смены; рядом могут быть и другие сообщения
      return { msg, lines: Object.fromEntries(msg.lines.map((l) => [l.key, l])) };
    }

    test('слиток за круг из 2 руды и дерева; сырьё кончилось — сторожит', async () => {
      const { b, w } = await hired(hills[3], { copper_ore: 7, wood: 5 });
      const { msg, lines } = await shift(w);
      expect(await storageOf(b)).toEqual({ copper_ore: 1, wood: 2, copper_ingot: 3 });
      expect(lines['job.line_crafted'].lists.list).toEqual([{ typeKey: 'copper_ingot', quantity: 3 }]);
      expect(lines).toHaveProperty(['job.line_no_raw']);
      expect(lines).not.toHaveProperty(['job.line_fetched_raw']); // других складов у рода нет
      expect(renderMessage(msg, 'ru')).toContain('🟧 Медный слиток ×3');
      expect(Number((await items.getSkill(database, w.id, 'smithing')).practice)).toBeGreaterThan(0);
    });

    test('гончар: керамика из 2 глины и дерева, растёт «Гончарное дело»', async () => {
      const { b, w } = await hired(hills[6], { clay: 8, wood: 4 }, 'potter_workshop');
      expect(jobService.postOf(b)).toMatchObject({ post: 'potter', skill: 'pottery', process: true });
      const { msg } = await shift(w);
      expect(await storageOf(b)).toEqual({ ceramics: 4 });
      expect(renderMessage(msg, 'ru')).toContain('🏺 Керамика ×4');
      expect(Number((await items.getSkill(database, w.id, 'pottery')).practice)).toBeGreaterThan(0);
      expect((await world.getCellInfo(database, b.q, b.r)).pollution).toEqual({ mudling: 0.25 });
    });

    test('сахаровар: сахар из 4 тростника и дерева, растёт «Кулинария»', async () => {
      const { b, w } = await hired(hills[10], { reed: 9, wood: 4 }, 'sugar_house');
      await shift(w);
      expect(await storageOf(b)).toEqual({ reed: 1, wood: 2, sugar: 2 });
      expect(Number((await items.getSkill(database, w.id, 'cooking')).practice)).toBeGreaterThan(0);
    });

    test('трактирщик: по умолчанию хлеб, хозяин сменил — живительный сок; блюда стопкой на складе', async () => {
      const { owner, b, w } = await hired(hills[12], { wheat: 16, ceramics: 4, sugar: 4, berries: 12 }, 'eatery');
      await shift(w);
      expect(await storageOf(b)).toEqual({ bread: 4, ceramics: 4, sugar: 4, berries: 12 });
      expect((await world.getCellInfo(database, b.q, b.r)).pollution).toEqual({ rancid_brothling: 0.25 });
      await tx((db) => houseService.setProduct(db, owner, b.id, 'vital_juice'));
      await database.query('DELETE FROM outbox');
      await shift(w);
      const left = await storageOf(b);
      expect(left.vital_juice).toBeGreaterThan(0);
      expect(left.bread).toBe(4);
      expect((left.sugar || 0) + left.vital_juice).toBe(4);
    });

    test('ткач: полотно — стопкой, хозяин сменил — рубахи из него же, с прочностью и подписью', async () => {
      const { owner, b, w } = await hired(hills[11], { flax: 16 }, 'weaving');
      await shift(w);
      expect(await storageOf(b)).toEqual({ linen_cloth: 4 });
      const { rows } = await database.query("SELECT durability FROM items WHERE container_type = 'storage' AND container_id = $1", [b.id]);
      expect(rows).toEqual([{ durability: null }]); // одна стопка, не четыре вещи
      expect((await world.getCellInfo(database, b.q, b.r)).pollution).toEqual({ disfigured_flaxling: 0.25 });
      await tx((db) => houseService.setProduct(db, owner, b.id, 'linen_shirt'));
      await database.query('DELETE FROM outbox');
      await shift(w);
      const { rows: shirts } = await database.query("SELECT maker_name, durability FROM items WHERE container_type = 'storage' AND container_id = $1 AND type_key = 'linen_shirt'", [b.id]);
      expect(shirts).toHaveLength(2);
      expect(shirts.every((s) => s.maker_name === w.name && s.durability > 0)).toBe(true);
    });

    test('кузнец: сначала кирка, хозяин сменил — топор; изделие с прочностью и подписью; чужой не сменит', async () => {
      const { owner, b, w } = await hired(hills[7], { copper_ingot: 8, wood: 12 }, 'smithy');
      await shift(w);
      const made = async (type) => (await database.query("SELECT * FROM items WHERE container_type = 'storage' AND container_id = $1 AND type_key = $2", [b.id, type])).rows;
      const picks = await made('copper_pick');
      expect(picks).toHaveLength(4);
      expect(picks.every((p) => Number(p.maker_slime_id) === Number(w.id) && p.maker_name === w.name && p.durability > 0)).toBe(true);
      expect(await storageOf(b)).toMatchObject({ wood: 8 });

      await expect(tx((db) => houseService.setProduct(db, w, b.id, 'copper_axe'))).rejects.toMatchObject({ code: 'no_access' });
      await expect(tx((db) => houseService.setProduct(db, owner, b.id, 'club'))).rejects.toMatchObject({ code: 'no_access' });
      const { buildingModel } = require('../../src/views/houseView');
      const card = await buildingModel(database, owner, b.id);
      expect(card.process).toMatchObject({ recipe: 'copper_pick' });
      expect(card.actions).toContainEqual({ name: 'building_product', id: Number(b.id), product: 'copper_axe', output: 'copper_axe' });
      expect((await buildingModel(database, w, b.id)).actions.map((a) => a.name)).not.toContain('building_product');

      // Бот: кнопка в карточке кузницы.
      const bot = createFakeBot();
      const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
      registerBuildingHandlers(bot, { database, activity, ...screen });
      const ctx = createCtx(owner.userId);
      await bot.sendCallback(ctx, `h:bd:${b.id}`);
      expect(ctx.out.edits.at(-1).text).toContain('Делает: ⛏️ Медная кирка (из ');
      await bot.sendCallback(ctx, `h:pr:${b.id}:copper_axe`);
      expect(JSON.stringify(ctx.out.edits.at(-1))).toContain(`h:pr:${b.id}:copper_pick`);
      await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('copper_ingot', 2, 'storage', $1)", [b.id]);
      await database.query('UPDATE slimes SET fatigue = 0, inspired_until = $2 WHERE id = $1', [w.id, new Date(clock.now().getTime() + 48 * HOUR)]);
      await shift(w);
      expect(await made('copper_axe')).toHaveLength(1);
      expect((await world.getCellInfo(database, b.q, b.r)).pollution).toHaveProperty('soot_imp');
    });

    test('кузнец: меч и медно-кожаный доспех — без знания «Медное литьё»; шкуры принимает склад кузницы', async () => {
      const { owner, b, w } = await hired(hills[13], { copper_ingot: 4, hide: 6 }, 'smithy');
      const made = async (type) => (await database.query("SELECT * FROM items WHERE container_type = 'storage' AND container_id = $1 AND type_key = $2", [b.id, type])).rows;
      await tx((db) => houseService.setProduct(db, owner, b.id, 'copper_hide_armor'));
      await shift(w);
      const armor = await made('copper_hide_armor');
      expect(armor).toHaveLength(2);
      expect(armor.every((a) => a.durability >= 120 && a.maker_name === w.name)).toBe(true);
      expect((await storageOf(b)).hide).toBeUndefined();

      await tx((db) => houseService.setProduct(db, owner, b.id, 'copper_sword'));
      await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('copper_ingot', 2, 'storage', $1)", [b.id]);
      await database.query('UPDATE slimes SET fatigue = 0, inspired_until = $2 WHERE id = $1', [w.id, new Date(clock.now().getTime() + 48 * HOUR)]);
      await shift(w);
      expect(await made('copper_sword')).toHaveLength(1);
    });

    test('чеканщик: монеты по качеству слитка и дерева — в казну рода хозяина, не на склад', async () => {
      const treasury = require('../../src/repositories/treasury');
      const { owner, b, w } = await hired(hills[8], {}, 'mint');
      const put = (type, n, quality) => database.query("INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ($1, $2, $3, 'storage', $4)", [type, n, quality, b.id]);
      await put('copper_ingot', 1, 1); await put('copper_ingot', 1, 4); await put('wood', 1, 1); await put('wood', 1, 3);
      const before = await treasury.count(database, owner.house_id, 'coin_copper');
      const { msg, lines } = await shift(w);
      expect(await treasury.count(database, owner.house_id, 'coin_copper')).toBe(before + 3 + 12); // (1+1)/2 = 1 → ×3 = 3, (4+3)/2 → 4 → ×3 = 12
      expect(await storageOf(b)).toEqual({});
      expect(lines['job.line_minted'].lists.list).toEqual([{ typeKey: 'coin_copper', quantity: 15 }]);
      expect(lines).not.toHaveProperty(['job.line_crafted']);
      expect(renderMessage(msg, 'ru')).toContain('отчеканено в казну рода');
      expect(Number((await items.getSkill(database, w.id, 'minting')).practice)).toBeGreaterThan(0);
      expect((await world.getCellInfo(database, b.q, b.r)).pollution).toHaveProperty('thief_crow', 0.25);
      // Карточка двора в боте и модель для сайта: выход 3–15 (качество × 3).
      const { buildingModel } = require('../../src/views/houseView');
      expect((await buildingModel(database, owner, b.id)).process).toMatchObject({ byInputQuality: true, perQuality: 3 });
      const bot = createFakeBot();
      const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
      registerBuildingHandlers(bot, { database, activity, ...screen });
      const ctx = createCtx(owner.userId);
      await bot.sendCallback(ctx, `h:bd:${b.id}`);
      expect(ctx.out.edits.at(-1).text).toContain('— 3–15 шт. по качеству сырья');
    });

    test('сырья нет на своём складе — берёт с других складов рода; чужое сырьё перерабатывающей не трогает', async () => {
      const cell = hills[9];
      const { owner, b, w } = await hired(cell, { copper_ore: 2 });
      const { rows: near } = await database.query(
        'SELECT q, r FROM cells WHERE territory_id = $1 AND NOT (q = $2 AND r = $3) ORDER BY q, r LIMIT 3', [cell.territory_id, cell.q, cell.r]);
      const building = async (kind, c, stock) => {
        const x = await land.createBuilding(database, { territoryId: cell.territory_id, q: c.q, r: c.r, kind, houseId: owner.house_id });
        await land.setStatus(database, x.id, 'active', { completedAt: new Date(), durability: 300 });
        for (const [type, n] of Object.entries(stock)) await houseService.addToContainer(database, 'storage', x.id, type, n, 3);
        return x;
      };
      const store = await building('storage', near[0], { copper_ore: 4, wood: 1 });
      const smithy = await building('smithy', near[1], { wood: 10 }); // дерево — сырьё кузницы
      const { msg, lines } = await shift(w);
      // Круг 1: 2 руды свои + дерево со «Склада»; дальше дерева нет нигде, кроме кузницы, — сторожит.
      expect(await storageOf(b)).toEqual({ copper_ingot: 1 });
      expect(await storageOf(store)).toEqual({ copper_ore: 4 });
      expect(await storageOf(smithy)).toEqual({ wood: 10 });
      expect(lines).toHaveProperty(['job.line_fetched_raw']);
      expect(lines).toHaveProperty(['job.line_no_raw']);
      expect(renderMessage(msg, 'ru')).toContain('сырьё взял с других складов рода');
      // Кузнице слитки с плавильни годятся (это не сырьё плавильни); своё дерево — со своего склада.
      const taken = {};
      await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('copper_ingot', 1, 'storage', $1)", [b.id]);
      expect(await tx((db) => houseService.takeProcessInputs(db, smithy, { copper_ingot: 2, wood: 1 }, taken))).toEqual({ fetched: true });
      expect(await storageOf(b)).toEqual({});
      expect(await storageOf(smithy)).toEqual({ wood: 9 });
      // Не хватает — ничего не списано.
      expect(await tx((db) => houseService.takeProcessInputs(db, smithy, { copper_ingot: 2, wood: 1 }))).toBeNull();
      expect(await storageOf(smithy)).toEqual({ wood: 9 });
    });

    test('/admin_smelter: плавильня с пустым складом, сырьё на складе усадьбы, слайм — плавильщик; смена берёт сырьё оттуда; повтор — то же; синтаксис; не админу — тишина', async () => {
      const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
      const prevAdmins = process.env.ADMIN_IDS;
      const me = await newSlime(hills[9]);
      process.env.ADMIN_IDS = String(me.userId);
      const abot = createFakeBot();
      registerAdminHandlers(abot, { database, activity });
      const admin = createCtx(me.userId);
      const send = async (cmd, arg = '') => { admin.match = arg; await abot.sendCommand(admin, cmd); return admin.out.replies.at(-1)?.text; };

      expect(await send('admin_smelter', 'x')).toContain('Синтаксис: /admin_smelter');
      expect(await send('admin_smelter')).toMatch(/^🔥 Плавильня рода на клетке \(.+\), её склад пуст; на складе усадьбы 4 медной руды и 2 дерева/);
      const { rows: [sm] } = await database.query("SELECT * FROM buildings WHERE house_id = $1 AND kind = 'smelter'", [me.house_id]);
      const { rows: [manor] } = await database.query("SELECT * FROM buildings WHERE house_id = $1 AND kind = 'manor'", [me.house_id]);
      await houseService.addToContainer(database, 'storage', sm.id, 'copper_ore', 5, 3);
      await send('admin_smelter'); // повтор: та же плавильня, склад снова пуст, числа те же
      expect((await database.query("SELECT count(*)::int AS n FROM buildings WHERE house_id = $1 AND kind = 'smelter'", [me.house_id])).rows[0].n).toBe(1);
      expect(await storageOf(sm)).toEqual({});
      expect(await storageOf(manor)).toMatchObject({ copper_ore: 4, wood: 2 });
      expect(await jobService.jobOf(database, me.id)).toMatchObject({ post: 'founder', kind: 'smelter' });

      await database.query('DELETE FROM outbox');
      expect(await send('admin_shift')).toMatch(/^💼 Выбранный слайм на смене: Плавильня/);
      for (let m = 0; m < JOBS.shiftMinutes; m += 60) {
        clock.advance(HOUR);
        while (await scheduler.runOnce()) { /* события */ }
      }
      const msg = (await outbox(me.userId)).find((x) => x.lines);
      expect(msg.lines.map((l) => l.key)).toContain('job.line_fetched_raw');
      expect(await storageOf(sm)).toEqual({ copper_ingot: 2 });
      expect(await storageOf(manor)).not.toHaveProperty('copper_ore');

      const other = await newSlime(hills[9]);
      const stranger = createCtx(other.userId);
      stranger.match = '';
      await abot.sendCommand(stranger, 'admin_smelter');
      expect(stranger.out.replies).toHaveLength(0);
      process.env.ADMIN_IDS = prevAdmins ?? '';
    });

    test('/admin_mint: двор с 1 слитком и 1 деревом качества из аргумента, слайм на дворе; удачная чеканка — качество × 3 в казну; повтор — то же; синтаксис; не админу — тишина', async () => {
      const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
      const treasury = require('../../src/repositories/treasury');
      const prevAdmins = process.env.ADMIN_IDS;
      const me = await newSlime(hills[10]);
      process.env.ADMIN_IDS = String(me.userId);
      const abot = createFakeBot();
      registerAdminHandlers(abot, { database, activity });
      const admin = createCtx(me.userId);
      const send = async (cmd, arg = '') => { admin.match = arg; await abot.sendCommand(admin, cmd); return admin.out.replies.at(-1)?.text; };

      expect(await send('admin_mint', '7')).toContain('Синтаксис: /admin_mint');
      expect(await send('admin_mint', '2')).toMatch(/^🪙 Монетный двор рода на клетке \(.+\); на его складе 1 медный слиток и 1 дерево качества 2\..*Удачная чеканка даст 6 монет/s);
      const { rows: [mint] } = await database.query("SELECT * FROM buildings WHERE house_id = $1 AND kind = 'mint'", [me.house_id]);
      const { rows: stock } = await database.query("SELECT type_key, quantity, quality FROM items WHERE container_type = 'storage' AND container_id = $1 ORDER BY type_key", [mint.id]);
      expect(stock).toEqual([{ type_key: 'copper_ingot', quantity: 1, quality: 2 }, { type_key: 'wood', quantity: 1, quality: 2 }]);
      expect(await send('admin_mint')).toContain('качества 1.'); // повтор: тот же двор, сырьё заново
      expect((await database.query("SELECT count(*)::int AS n FROM buildings WHERE house_id = $1 AND kind = 'mint'", [me.house_id])).rows[0].n).toBe(1);
      expect(await storageOf(mint)).toEqual({ copper_ingot: 1, wood: 1 });
      expect(await jobService.jobOf(database, me.id)).toMatchObject({ kind: 'mint' });

      const before = await treasury.count(database, me.house_id, 'coin_copper');
      await database.query('UPDATE slimes SET fatigue = 0, inspired_until = $2 WHERE id = $1', [me.id, new Date(clock.now().getTime() + 48 * HOUR)]);
      expect(await send('admin_shift')).toMatch(/^💼 Выбранный слайм на смене: Монетный двор/);
      for (let m = 0; m < JOBS.shiftMinutes; m += 60) {
        clock.advance(HOUR);
        while (await scheduler.runOnce()) { /* события */ }
      }
      expect(await storageOf(mint)).toEqual({});
      expect(await treasury.count(database, me.house_id, 'coin_copper')).toBe(before + 3); // качество 1 × 3

      const other = await newSlime(hills[10]);
      const stranger = createCtx(other.userId);
      stranger.match = '';
      await abot.sendCommand(stranger, 'admin_mint');
      expect(stranger.out.replies).toHaveLength(0);
      process.env.ADMIN_IDS = prevAdmins ?? '';
    });

    test('неудача сырьё не тратит', async () => {
      const { b, w } = await hired(hills[4], { copper_ore: 4, wood: 2 });
      next = 0.99;
      const { lines } = await shift(w);
      expect(await storageOf(b)).toEqual({ copper_ore: 4, wood: 2 });
      expect(lines['job.line_misfired'].params).toEqual({ n: 4 });
    });

    test('склад плавильни: только сырьё и слитки; для АФК «на склад» его нет', async () => {
      const { owner, b } = await withSmelter(hills[5]);
      await items.addToInventory(database, owner.id, { typeKey: 'stone', quantity: 1 });
      const stone = (await items.listInventory(database, owner.id)).find((i) => i.type_key === 'stone');
      await expect(tx((db) => houseService.putToStorage(db, owner, stone.id, 1, b.id))).rejects.toMatchObject({ code: 'only_kind' });
      expect(await houseService.storageHere(database, owner)).toBeNull();
      expect((await houseService.storagesHere(database, owner)).map((x) => x.kind)).toEqual(['smelter']);
      expect(gathering.gatherablesAt('hill')).toHaveLength(2);
    });
  });
});
