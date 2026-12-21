// Указы правителя (GDD §3.15): экран «📜 Указ», указ в АФК (стройматериалы, сбор), «вне указов»,
// перерыв между указами, потеря страны. Нужна DATABASE_URL_TEST (все таблицы в ней очищаются!).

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
const { ensurePlayer } = require('../../src/services/playerService');
const decreeService = require('../../src/services/decreeService');
const { DECREES } = require('../../src/constants/decrees');
const houseService = require('../../src/services/houseService');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerRealmHandlers } = require('../../src/handlers/realm-handlers');
const { registerDecreeHandlers } = require('../../src/handlers/decree-handlers');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const land = require('../../src/repositories/land');
const world = require('../../src/repositories/world');
const hex = require('../../src/sim/hex');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const MIN = 60 * 1000;

describeDb('указы правителя (PostgreSQL)', () => {
  let clock;
  let afk;
  let activity;
  let scheduler;
  let bot;
  let territories; // [{ id, clay: {q,r}, other: {q,r} }] — ничьи территории с клетками глины
  let nextUser = 52000;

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
    // Территории вне стартовой зоны, где есть берег (глина) и ещё клетка суши — под склад.
    const { rows } = await database.query(`
      SELECT t.id,
             (SELECT json_build_object('q', c.q, 'r', c.r) FROM cells c WHERE c.territory_id = t.id AND c.terrain = 'riverbank' ORDER BY c.q, c.r LIMIT 1) AS clay,
             (SELECT json_build_object('q', c.q, 'r', c.r) FROM cells c WHERE c.territory_id = t.id AND c.terrain IN ('meadow', 'field', 'grove') ORDER BY c.q, c.r LIMIT 1) AS other
        FROM territories t WHERE NOT t.is_starter_zone ORDER BY t.id`);
    territories = rows.filter((t) => t.clay && t.other);
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  beforeEach(() => {
    clock = createFakeClock(NEUTRAL_TIME);
    const movement = createMovementService({ database, clock });
    activity = createActivityService({ database, clock, rngFor: () => ({ next: () => 0 }) });
    const combat = createCombatService({ database, clock });
    afk = createAfkService({ database, clock, movement, activity, combat });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: {
        ...BACKGROUND_NOOP,
        [movement.STEP_EVENT]: movement.handleStepEvent,
        [activity.ACTIVITY_EVENT]: activity.handleActivityEvent,
        [combat.TURN_EVENT]: combat.handleTurnEvent,
        [combat.REVIVE_EVENT]: combat.handleReviveEvent,
        [combat.SEARCH_EVENT]: combat.handleSearchEvent,
        [afk.THINK_EVENT]: afk.handleThinkEvent
      }
    });
    bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerRealmHandlers(bot, { database, ...screen });
    registerDecreeHandlers(bot, { database, ...screen });
  });

  async function run(minutes, stepMinutes = 1) {
    for (let t = 0; t < minutes; t += stepMinutes) {
      clock.advance(stepMinutes * MIN);
      while (await scheduler.runOnce()) { /* созревшие события */ }
    }
  }

  /** Правитель: новый род со своей территорией (страна начинается с земли), слайм на клетке глины. */
  async function ruler(i, { mastered = ['foraging'] } = {}) {
    const t = territories[i];
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.transaction((db) => require('../../src/services/tutorialService').skip(db, nextUser));
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, t.clay.q, t.clay.r]);
    await database.query('UPDATE territories SET owner_house_id = $2 WHERE id = $1', [t.id, slime.house_id]);
    for (const skill of mastered) {
      await items.saveSkill(database, slime.id, skill, { practice: 5, manual_successes: 5, mastered_at: clock.now() }, clock.now());
    }
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser, territory: t };
  }

  async function storage(owner) {
    const t = owner.territory;
    const b = await land.createBuilding(database, { territoryId: t.id, q: t.other.q, r: t.other.r, kind: 'storage', houseId: owner.house_id });
    await land.setStatus(database, b.id, 'active', { completedAt: clock.now(), durability: 300 });
    return land.getBuilding(database, b.id);
  }

  /** АФК со сценарием игрока «Собирать и есть» — указ должен быть выше него. */
  async function afkOn(slime) {
    const id = await afk.addPreset(slime.id, 'forage_eat', 'Собирать и есть');
    await afk.toggleScenario(slime.id, id);
    await afk.setAfk(slime.id, true);
  }

  const outbox = async (chatId) => (await database.query('SELECT payload FROM outbox WHERE chat_id = $1 ORDER BY id', [chatId])).rows.map((r) => r.payload);

  test('экран «👑 Страна» → «📜 Указ»: издать, перерыв 1 ч, отменить; без страны — отказ', async () => {
    const me = await ruler(0);
    const ctx = createCtx(me.userId);
    await bot.sendCallback(ctx, 'rl:o');
    const realmScreen = ctx.out.edits.at(-1) || ctx.out.replies.at(-1);
    expect(realmScreen.text).toContain('📜 Указа нет');
    expect(buttons(realmScreen.extra)).toContain('dc:o');

    await bot.sendCallback(ctx, 'dc:o');
    expect(buttons(ctx.out.edits.at(-1).extra)).toEqual(expect.arrayContaining(['dc:v:build', 'dc:v:food', 'dc:v:materials', 'dc:v:rally']));
    // Клик по указу — сначала описание (GDD §3.15.4), указ ещё не издан.
    await bot.sendCallback(ctx, 'dc:v:materials');
    expect(ctx.out.edits.at(-1).text).toContain('Что делают:');
    expect(ctx.out.edits.at(-1).text).toContain('Сейчас на складах: 🪵 Древесина 0/200');
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain('dc:k:materials');
    expect(await decreeService.getDecree(database, me.house_id)).toBeNull();
    await bot.sendCallback(ctx, 'dc:v:rally');
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain('dc:r');
    await bot.sendCallback(ctx, 'dc:k:materials');
    expect(await decreeService.getDecree(database, me.house_id)).toMatchObject({ kind: 'materials' });
    expect(ctx.out.edits.at(-1).text).toContain('🪵 Стройматериалы');
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain('dc:x');
    // На экране указа — запас к цели; описание — по кнопке (GDD §3.15.4).
    expect(ctx.out.edits.at(-1).text).toContain('Древесина 0/200');
    expect(ctx.out.edits.at(-1).text).not.toContain('Что делают:');

    if (DECREES.changeCooldownHours > 0) {
      // Перерыв между указами — отказ, указ прежний.
      await bot.sendCallback(ctx, 'dc:k:food');
      expect(ctx.out.answers.at(-1)).toMatchObject({ show_alert: true, text: expect.stringContaining('раза в час') });
      expect((await decreeService.getDecree(database, me.house_id)).kind).toBe('materials');
    } else {
      // Перерыв выключен на время теста (GDD §3.15.1) — указ меняется сразу.
      await bot.sendCallback(ctx, 'dc:k:food');
      expect((await decreeService.getDecree(database, me.house_id)).kind).toBe('food');
      expect(ctx.out.edits.at(-1).text).toContain('0/100');
    }

    // Отменить — всегда.
    await bot.sendCallback(ctx, 'dc:x');
    expect(await decreeService.getDecree(database, me.house_id)).toBeNull();

    // Род без земли — не правитель.
    const { slime: stranger } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    const sctx = createCtx(nextUser);
    await bot.sendCallback(sctx, 'dc:o');
    expect(sctx.out.answers.at(-1)).toMatchObject({ show_alert: true });
    await expect(database.transaction((db) => decreeService.issue(db, stranger.house_id, 'build'))).rejects.toMatchObject({ code: 'not_ruler' });
  });

  test('🪵 Стройматериалы в АФК: слайм бросает свой сценарий, добывает глину и сносит на склад рода; в сводке — строка указа', async () => {
    const me = await ruler(1);
    const st = await storage(me);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'materials', { now: clock.now() }));
    await afkOn(me);
    await run(8 * 60, 5);
    const stored = (await houseService.listStorage(database, st.id)).filter((i) => i.type_key === 'clay').reduce((s, i) => s + i.quantity, 0);
    expect(stored).toBeGreaterThan(0);
    const { rows } = await database.query("SELECT params FROM journal_entries WHERE slime_id = $1 AND type = 'decree.acted'", [me.id]);
    expect(rows.some((r) => r.params.kind === 'materials' && r.params.moved?.clay > 0)).toBe(true);
    // Уведомлений на каждое действие нет.
    expect((await outbox(me.userId)).filter((p) => String(p.key).startsWith('afk.fail'))).toHaveLength(0);
  });

  test('📍 Сбор: слайм идёт к месту сбора и стоит там; снятый указ — к своему сценарию', async () => {
    const me = await ruler(2);
    const point = me.territory.other;
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'rally', { point, now: clock.now() }));
    await afkOn(me);
    await run(4 * 60, 5);
    const there = await players.getSlime(database, me.id);
    expect(hex.distance(there, point)).toBe(0);
    expect(there.afk_state.scenario_id).toBe('decree:rally');
    // На экране слайма — строка указа.
    const ctx = createCtx(me.userId);
    await bot.sendCallback(ctx, 'm:slime');
    const screen = ctx.out.edits.at(-1) || ctx.out.replies.at(-1);
    expect(screen.text).toContain('📜 Указ: 📍 Сбор');
    expect(buttons(screen.extra)).toContain('dc:ex');

    await decreeService.cancel(database, me.house_id);
    await run(60, 5);
    expect((await players.getSlime(database, me.id)).afk_state?.scenario_id).not.toBe('decree:rally');
  });

  test('🙉 Вне указов: слайм указ не слушает и живёт своим сценарием', async () => {
    const me = await ruler(3);
    const point = me.territory.other;
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'rally', { point, now: clock.now() }));
    const ctx = createCtx(me.userId);
    await bot.sendCallback(ctx, 'dc:ex');
    expect((await players.getSlime(database, me.id)).decree_exempt).toBe(true);
    await afkOn(me);
    await run(60, 5);
    const s = await players.getSlime(database, me.id);
    expect(s.afk_state?.scenario_id).not.toBe('decree:rally');
    expect((await decreeService.statusFor(database, s, clock.now())).status).toBe('exempt');
  });

  test('род потерял страну — указ снят, правителю одно сообщение', async () => {
    const me = await ruler(4);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    await database.query('UPDATE territories SET owner_house_id = NULL WHERE id = $1', [me.territory.id]);
    expect(await decreeService.activeDecree(database, me.house_id)).toBeNull();
    expect(await decreeService.activeDecree(database, me.house_id)).toBeNull();
    expect((await outbox(me.userId)).filter((p) => p.key === 'decree.lost_realm')).toHaveLength(1);
  });

  test('🏗 Стройка без стройплощадок — пропуск с причиной', async () => {
    const me = await ruler(5);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    const plan = await decreeService.planFor(database, me, { mastered: new Set(['foraging', 'construction']), now: clock.now() });
    expect(plan).toEqual({ kind: 'build', skip: 'no_sites' });
  });

  /** Стройплощадка «Кожевни» (нужна практика «Строительства» 20) на клетке слайма; stock — снесённое. */
  async function tannerySite(owner, stock) {
    const b = await land.createBuilding(database, { territoryId: owner.territory.id, q: owner.q, r: owner.r, kind: 'tannery', houseId: owner.house_id });
    for (const [k, n] of Object.entries(stock)) await land.addSiteStock(database, b.id, k, n);
    return b;
  }
  const setConstruction = (slime, practice) =>
    items.saveSkill(database, slime.id, 'construction', { practice, manual_successes: 5, mastered_at: clock.now() }, clock.now());

  test('🏗 Стройка: мало практики «Строительства» для постройки — строить не берётся, пропуск с причиной (баг 2026-12-18)', async () => {
    const me = await ruler(6);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    await tannerySite(me, { wood: 40, stone: 20, hide: 10 }); // всё снесено — осталось строить
    await setConstruction(me, 5);
    const mastered = new Set(['foraging', 'construction']);
    expect(await decreeService.planFor(database, me, { mastered, now: clock.now() })).toEqual({ kind: 'build', skip: 'builder_skill' });
    const st = await decreeService.statusFor(database, { ...(await players.getSlime(database, me.id)), afk: true }, clock.now());
    expect(st).toMatchObject({ status: 'skip', reason: 'builder_skill' });
    // Регрессия: практики хватает — строит.
    await setConstruction(me, 25);
    const plan = await decreeService.planFor(database, me, { mastered, now: clock.now() });
    expect(plan.scenario.id).toMatch(/^decree:build:b:/);
  });

  test('🏗 Стройка в АФК слабым строителем — без «не смог начать дело (builder_skill)», слайм живёт своим сценарием', async () => {
    const me = await ruler(0);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    // Как на стенде — /admin_build_site; повтор — та же стройка.
    const r1 = await database.transaction((db) => require('../../src/services/adminBuildSiteService').placeFullSite(db, me.id));
    const r2 = await database.transaction((db) => require('../../src/services/adminBuildSiteService').placeFullSite(db, me.id));
    expect(r1).toMatchObject({ ok: true, created: true });
    expect(r2).toMatchObject({ ok: true, created: false, siteId: r1.siteId });
    expect(await land.siteStock(database, r1.siteId)).toEqual({ wood: 40, stone: 20, hide: 10 });
    await setConstruction(me, 5);
    await afkOn(me);
    await run(3 * 60, 5);
    expect((await outbox(me.userId)).filter((p) => p.key === 'afk.fail_start')).toHaveLength(0);
    expect(String((await players.getSlime(database, me.id)).afk_state?.scenario_id || '')).not.toMatch(/^decree:/);
  });

  test('указ в АФК не начался — молча пропуск, без заметки игроку (GDD §3.15.3)', async () => {
    const me = await ruler(3);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    await tannerySite(me, { wood: 40, stone: 20, hide: 10 });
    await setConstruction(me, 25);
    const err = Object.assign(new Error('nope'), { code: 'nothing_to_build' });
    const spy = jest.spyOn(activity, 'startBuild').mockRejectedValue(err);
    await afkOn(me);
    await run(2 * 60, 5);
    expect(spy).toHaveBeenCalled();
    expect((await outbox(me.userId)).filter((p) => p.key === 'afk.fail_start')).toHaveLength(0);
    expect((await players.getSlime(database, me.id)).afk_state?.decree_skip_until).toBeTruthy();
    spy.mockRestore();
  });

  test('🏗 Стройка: камень в усадьбе, на её клетке пустой шалаш — слайм берёт из усадьбы и сносит, а не ходит кругами (проверка стенда 2026-12-18)', async () => {
    const me = await ruler(5);
    const t = me.territory;
    const siteCell = t.clay; // слайм уже здесь
    const manor = await land.createBuilding(database, { territoryId: t.id, q: t.other.q, r: t.other.r, kind: 'manor', houseId: me.house_id });
    await land.setStatus(database, manor.id, 'active', { completedAt: clock.now(), durability: 500 });
    const hut = await land.createBuilding(database, { territoryId: t.id, q: t.other.q, r: t.other.r, kind: 'hut', houseId: me.house_id });
    await land.setStatus(database, hut.id, 'active', { completedAt: clock.now(), durability: 100 });
    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('stone', 50, 'storage', $1)", [manor.id]);
    // Стройка, где строить не дорос (строитель от 20): остаётся носить камень.
    const site = await land.createBuilding(database, { territoryId: t.id, q: siteCell.q, r: siteCell.r, kind: 'tannery', houseId: me.house_id });
    await land.addSiteStock(database, site.id, 'wood', 40);
    await land.addSiteStock(database, site.id, 'hide', 10);
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [me.id, siteCell.q, siteCell.r]);
    await setConstruction(me, 5);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    await afkOn(me);
    await run(3 * 60, 5);
    expect((await land.siteStock(database, site.id)).stone).toBe(20);
  });

  test('🏗 Стройка: у рода несколько строек — причина пропуска «мало практики», а не последней стройки', async () => {
    const me = await ruler(4);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    await tannerySite(me, { wood: 40, stone: 20, hide: 10 }); // ближняя: осталось строить
    // Дальняя: нужны камень и медь — со складов не взять, добыть нечем.
    const far = me.territory.other;
    await land.createBuilding(database, { territoryId: me.territory.id, q: far.q, r: far.r, kind: 'town_hall', houseId: me.house_id });
    await setConstruction(me, 5);
    const plan = await decreeService.planFor(database, me, { mastered: new Set(['foraging', 'construction']), now: clock.now() });
    expect(plan).toEqual({ kind: 'build', skip: 'builder_skill' });
  });

  test('🏗 Стройка: усадьба рода на ничьей земле — цель указа, слайм идёт туда и строит (баг владельца 2026-12-21)', async () => {
    const me = await ruler(1);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    const mastered = new Set(['foraging', 'construction']);
    await setConstruction(me, 5); // усадьбе строитель от 0
    expect(await decreeService.planFor(database, me, { mastered, now: clock.now() })).toEqual({ kind: 'build', skip: 'no_sites' });
    // Как на стенде — /admin_manor_site; повтор — та же стройка.
    const svc = require('../../src/services/adminManorSiteService');
    const r1 = await database.transaction((db) => svc.placeManorSite(db, me.id));
    const r2 = await database.transaction((db) => svc.placeManorSite(db, me.id));
    expect(r1).toMatchObject({ ok: true, created: true });
    expect(r2).toMatchObject({ ok: true, created: false, siteId: r1.siteId });
    expect(r1.distance).toBeGreaterThan(0);
    expect(r1.distance).toBeLessThanOrEqual(DECREES.maxCells);
    const t = await land.getTerritory(database, r1.territory.id);
    expect(t.owner_house_id).toBeNull();
    const plan = await decreeService.planFor(database, me, { mastered, now: clock.now() });
    expect(plan.scenario.id).toBe(`decree:build:b:${r1.siteId}`);
    expect(plan.targets[`decree:build:b:${r1.siteId}:0`]).toEqual(r1.cell);
    // В АФК слайм доходит до чужой ещё земли и строит усадьбу.
    await afkOn(me);
    await run(1);
    const walking = await players.getSlime(database, me.id);
    expect(walking.activity).toMatchObject({ type: 'move', target: r1.cell });
    // Как на стенде — /admin_arrive: путь завершён сразу, АФК думает дальше и берётся строить.
    const arrived = await database.transaction((db) => require('../../src/services/adminArriveService').finishMove(db, me.id, clock.now()));
    expect(arrived).toMatchObject({ ok: true, cell: r1.cell, auto: true });
    expect(await database.transaction((db) => require('../../src/services/adminArriveService').finishMove(db, me.id, clock.now())))
      .toMatchObject({ ok: false });
    await run(1);
    expect((await players.getSlime(database, me.id)).activity).toMatchObject({ type: 'build' });
    await run(4 * 60, 5);
    expect(Object.values((await land.getBuilding(database, r1.siteId)).used || {}).some((n) => n > 0)).toBe(true);
    expect((await outbox(me.userId)).filter((p) => p.key === 'afk.fail_start')).toHaveLength(0);
    await afk.setAfk(me.id, false);

    // Пустая стройка: недостающее добывается и на территории самой стройки.
    await database.query("DELETE FROM items WHERE container_type = 'site' AND container_id = $1", [r1.siteId]);
    const siteCells = (await database.query('SELECT q, r FROM cells WHERE territory_id = $1', [t.id])).rows.map((c) => `${c.q},${c.r}`);
    const realm = (await decreeService.realmCells(database, me.house_id)).map((c) => `${c.q},${c.r}`);
    const gather = await decreeService.planFor(database, me, { mastered: new Set(['foraging', 'construction', 'woodcutting', 'mining', 'digging']), now: clock.now() });
    expect(gather.scenario.id).toMatch(new RegExp(`^decree:build:g:${r1.siteId}:`));
    const [, , , , , cell] = gather.scenario.id.split(':');
    expect(siteCells.includes(cell) || realm.includes(cell)).toBe(true);
  });

  test('🏗 Стройка: стройка рода на чужой земле — не цель указа (регрессия)', async () => {
    const me = await ruler(2);
    const other = await ruler(6);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    await land.createBuilding(database, { territoryId: other.territory.id, q: other.territory.other.q, r: other.territory.other.r, kind: 'manor', houseId: me.house_id });
    const plan = await decreeService.planFor(database, me, { mastered: new Set(['foraging', 'construction']), now: clock.now() });
    expect(plan).toEqual({ kind: 'build', skip: 'no_sites' });
  });
});
