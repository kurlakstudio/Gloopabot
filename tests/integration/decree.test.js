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
const { createAfkService, scheduleThink } = require('../../src/services/afkService');
const { createScheduler } = require('../../src/worker/scheduler');
const { ensurePlayer } = require('../../src/services/playerService');
const decreeService = require('../../src/services/decreeService');
const treasury = require('../../src/repositories/treasury');
const { DECREES } = require('../../src/constants/decrees');
const houseService = require('../../src/services/houseService');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerRealmHandlers } = require('../../src/handlers/realm-handlers');
const { registerDecreeHandlers } = require('../../src/handlers/decree-handlers');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const land = require('../../src/repositories/land');
const world = require('../../src/repositories/world');
const { BUILDINGS } = require('../../src/constants/buildings');
const hex = require('../../src/sim/hex');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { createRng } = require('../../src/sim/rng');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const MIN = 60 * 1000;

describeDb('указы правителя (PostgreSQL)', () => {
  let fightRng;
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
    // Правило «строитель от N» проверяется на кожевне и ратуше: у включённых построек порог 0.
    for (const k of ['tannery', 'town_hall']) BUILDINGS[k].disabled = false;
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
    for (const k of ['tannery', 'town_hall']) BUILDINGS[k].disabled = true;
    await database.close();
  });

  beforeEach(() => {
    clock = createFakeClock(NEUTRAL_TIME);
    const movement = createMovementService({ database, clock });
    activity = createActivityService({ database, clock, rngFor: () => ({ next: () => 0 }) });
    fightRng = null; // обычно бой случаен; тест может задать свои кости
    const combat = createCombatService({ database, clock, rng: { ...createRng(Date.now()), next: () => (fightRng ? fightRng() : Math.random()) } });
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
    await treasury.add(database, slime.house_id, 'coin_copper', 100); // указы платные (GDD §3.15.1)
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

  /** АФК без сценариев — только указ. */
  async function afkBare(slime) {
    await database.query('UPDATE slimes SET afk = true WHERE id = $1', [slime.id]);
    await scheduleThink(database, slime.id, clock.now());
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
    for (const k of ['wood', 'stone']) await stock(st, k, 200); // меньше всего — глины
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

  /** Род на территории с лесом и ещё клеткой под склад; слайм — на клетке склада. */
  async function woodland(n) {
    const { rows } = await database.query(`SELECT t.id,
        (SELECT json_build_object('q', c.q, 'r', c.r) FROM cells c WHERE c.territory_id = t.id AND c.terrain IN ('forest', 'grove') ORDER BY c.q, c.r LIMIT 1) AS clay,
        (SELECT json_build_object('q', c.q, 'r', c.r) FROM cells c WHERE c.territory_id = t.id AND c.terrain IN ('meadow', 'field') ORDER BY c.q, c.r LIMIT 1) AS other
      FROM territories t WHERE NOT t.is_starter_zone AND t.owner_house_id IS NULL ORDER BY t.id DESC`);
    const list = rows.filter((t) => t.clay && t.other);
    territories.push(list[n]);
    const me = await ruler(territories.length - 1, { mastered: ['woodcutting'] });
    const st = await storage(me);
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [me.id, st.q, st.r]);
    return { me: { ...(await players.getSlime(database, me.id)), userId: me.userId, territory: me.territory }, st };
  }
  const stock = (st, key, quantity, durability = null) => database.query(
    "INSERT INTO items (type_key, quantity, quality, durability, container_type, container_id) VALUES ($1, $2, 3, $3, 'storage', $4)", [key, quantity, durability, st.id]);
  const planOf = async (me, extra = {}) => decreeService.planFor(database, me, {
    mastered: new Set(['woodcutting']), counts: await items.countByType(database, me.id), now: clock.now(), canCarry: () => true, decree: { kind: 'materials' }, ...extra
  });

  test('A8: 🪵 без топора — берёт рабочий со склада (сломанный не в счёт); нет — делает; не из чего — рубит так', async () => {
    const { me, st } = await woodland(0);
    await stock(st, 'clay', 200);
    expect((await planOf(me)).scenario.steps[1]).toMatchObject({ type: 'gather', resource: 'wood' }); // пусто — без инструмента
    await stock(st, 'stone_axe', 1, 0);
    expect((await planOf(me)).scenario.id).not.toContain(':tool:');
    await stock(st, 'stone', 2); await stock(st, 'wood', 2);
    let plan = await planOf(me);
    expect(plan.scenario.id).toBe(`decree:materials:wood:tool:s:${st.id}`);
    expect(plan.scenario.steps.map((s) => s.type)).toEqual(['go', 'fetch', 'fetch', 'craft', 'equip']);
    await stock(st, 'copper_axe', 1, 50); await stock(st, 'stone_axe', 1, 50);
    plan = await planOf(me);
    expect(plan.scenario.steps[1]).toMatchObject({ type: 'fetch', resource: 'copper_axe', working: true });
    // С добычей в сумке за инструментом не ходит.
    expect((await planOf(me, { counts: { wood: 5 } })).scenario.id).not.toContain(':tool:');
  });

  test('последнее не делят (GDD §3.6.1): дерева на своей земле 1, его рубит слайм рода — указ не шлёт туда второго', async () => {
    const reserves = require('../../src/repositories/reserves');
    const { me, st } = await woodland(5);
    await stock(st, 'stone', 200); await stock(st, 'clay', 200); // меньше всего — дерева
    const tid = Number(me.territory.id);
    const territoryOf = async (at) => Number((await database.query('SELECT territory_id FROM cells WHERE q = $1 AND r = $2', [at.q, at.r])).rows[0].territory_id);
    await reserves.lockReserve(database, tid, 'wood');
    await reserves.setReserve(database, tid, 'wood', 1);
    let p = await planOf(me);
    expect(p.scenario.id).toContain('decree:materials:wood');
    expect(await territoryOf(p.targets[`${p.scenario.id}:0`])).toBe(tid); // никто не рубит — последнее можно
    const mate = await players.createSlime(database, { houseId: me.house_id, name: 'Лесоруб', q: me.territory.clay.q, r: me.territory.clay.r });
    await database.query(`UPDATE slimes SET activity = '{"type":"gather","resource":"wood","minutes":5}' WHERE id = $1`, [mate.id]);
    p = await planOf(me);
    if (p.scenario?.id.includes(':wood')) expect(await territoryOf(p.targets[`${p.scenario.id}:0`])).not.toBe(tid);
    // Дерева 2 — хватит на двоих.
    await reserves.setReserve(database, tid, 'wood', 2);
    p = await planOf(me);
    expect(await territoryOf(p.targets[`${p.scenario.id}:0`])).toBe(tid);
    await database.query('DELETE FROM slimes WHERE id = $1', [mate.id]);
  });

  test('A8: в АФК по указу слайм сам делает топор, надевает и рубит', async () => {
    const { me, st } = await woodland(1);
    await stock(st, 'stone', 2); await stock(st, 'wood', 2); await stock(st, 'berries', 60); await stock(st, 'clay', 200);
    await items.saveSkill(database, me.id, 'foraging', { practice: 5, manual_successes: 5, mastered_at: clock.now() }, clock.now());
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'materials', { now: clock.now() }));
    await afkOn(me);
    await run(6 * 60, 2);
    expect((await items.listEquipped(database, me.id)).map((i) => i.type_key)).toContain('stone_axe');
    const { rows: [w] } = await database.query("SELECT COALESCE(sum(quantity), 0)::int AS n FROM items WHERE type_key = 'wood' AND ((container_type = 'storage' AND container_id = $1) OR (container_type = 'slime' AND container_id = $2))", [st.id, me.id]);
    expect(w.n).toBeGreaterThan(0);
  });

  test('P5: склад не принимает дерево — по указу его не добывают', async () => {
    const { me, st } = await woodland(2);
    await database.transaction((db) => houseService.setStorageAccept(db, me.house_id, st.id, 'wood', false));
    expect((await planOf(me)).scenario.id).not.toContain(':wood:'); // берётся за камень или глину
    for (const k of ['stone', 'clay']) await database.transaction((db) => houseService.setStorageAccept(db, me.house_id, st.id, k, false));
    expect(await planOf(me)).toMatchObject({ skip: 'storage_refused' });
  });

  test('A9: ничья клетка у границы (≤ 3) подходит для стройматериалов; занятая другим родом — нет', async () => {
    const { rows } = await database.query('SELECT c.q, c.r, c.terrain, c.territory_id, t.owner_house_id, t.is_starter_zone FROM cells c JOIN territories t ON t.id = c.territory_id');
    const by = new Map();
    for (const c of rows) { const k = Number(c.territory_id); if (!by.has(k)) by.set(k, []); by.get(k).push(c); }
    const dist = (a, b) => (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2;
    const clays = rows.filter((c) => c.terrain === 'riverbank' && !c.is_starter_zone && !c.owner_house_id);
    // Своя территория без берега, а ничья глина — в трёх клетках.
    const home = [...by.values()].find((cs) => !cs[0].owner_house_id && !cs[0].is_starter_zone && !cs.some((c) => c.terrain === 'riverbank')
      && cs.some((c) => ['meadow', 'field', 'grove'].includes(c.terrain)) && clays.some((x) => cs.some((c) => dist(c, x) <= 3)));
    const spot = home.find((c) => ['meadow', 'field', 'grove'].includes(c.terrain));
    territories.push({ id: Number(home[0].territory_id), clay: { q: spot.q, r: spot.r }, other: { q: spot.q, r: spot.r } });
    const me = await ruler(territories.length - 1);
    const full = await storage(me);
    for (const k of ['wood', 'stone']) await stock(full, k, 200);
    const plan = () => planOf(me, { mastered: new Set(['foraging']) });
    const p = await plan();
    expect(p.scenario.id).toContain('decree:materials:clay');
    const at = p.targets[`${p.scenario.id}:0`];
    const cell = rows.find((c) => c.q === at.q && c.r === at.r);
    expect(cell).toMatchObject({ terrain: 'riverbank', owner_house_id: null });
    expect(Math.min(...home.map((c) => dist(c, cell)))).toBeLessThanOrEqual(3);
    // Все соседние земли — чужого рода: добывать негде.
    const other = await ruler(0);
    const { rows: taken } = await database.query('UPDATE territories SET owner_house_id = $1 WHERE owner_house_id IS NULL AND NOT is_starter_zone RETURNING id', [other.house_id]);
    try {
      expect(await plan()).toMatchObject({ skip: 'no_place' });
    } finally {
      await database.query('UPDATE territories SET owner_house_id = NULL WHERE id = ANY($1)', [taken.map((t) => t.id)]);
    }
  });

  test('📍 Сбор без сценариев: слайм идёт к месту сбора и стоит там', async () => {
    const me = await ruler(2);
    const point = me.territory.other;
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'rally', { point, now: clock.now() }));
    await afkBare(me);
    await run(4 * 60, 5);
    const there = await players.getSlime(database, me.id);
    expect(hex.distance(there, point)).toBe(0);
    expect(there.afk_state.scenario_id).toBe('decree:rally');
    await decreeService.cancel(database, me.house_id);
  });

  test('📍 Сбор: на месте сбора слайм делает свой сценарий, не уходя (2027-01-02); снятый указ — к своему сценарию', async () => {
    // Территория с лугом — там растут ягоды сценария «Собирать и есть».
    const { rows: meadows } = await database.query("SELECT territory_id, q, r FROM cells WHERE terrain = 'meadow' AND territory_id = ANY($1) ORDER BY territory_id, q, r", [territories.map((t) => t.id)]);
    const me = await ruler(territories.findIndex((t) => Number(t.id) === Number(meadows[0].territory_id)));
    const point = { q: meadows[0].q, r: meadows[0].r };
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'rally', { point, now: clock.now() }));
    await afkOn(me);
    await run(4 * 60, 5);
    const there = await players.getSlime(database, me.id);
    expect(hex.distance(there, point)).toBe(0);
    // Набрал ягод сценария (до 20) прямо на месте сбора; набрал — стоит по указу.
    const berries = (await items.listInventory(database, me.id)).filter((i) => i.type_key === 'berries').reduce((n, i) => n + Number(i.quantity), 0);
    expect(berries).toBeGreaterThanOrEqual(20);
    expect(await decreeService.statusFor(database, there, clock.now())).toMatchObject({ status: 'busy', here: true });
    // На экране слайма — строка указа.
    const ctx = createCtx(me.userId);
    await bot.sendCallback(ctx, 'm:slime');
    const screen = ctx.out.edits.at(-1) || ctx.out.replies.at(-1);
    expect(screen.text).toContain('📜 Указ: 📍 Сбор');
    expect(screen.text).toContain('занимается делами АФК здесь, не уходя');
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

  test('🏗 Стройка: постройку на переработке указ не достраивает (баг 2026-12-19: достроилась кожевня)', async () => {
    const me = await ruler(2);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    await tannerySite(me, { wood: 40, stone: 20, hide: 10 });
    await setConstruction(me, 25);
    const plan = () => decreeService.planFor(database, me, { mastered: new Set(['construction']), now: clock.now() });
    BUILDINGS.tannery.disabled = true;
    try {
      expect(await plan()).toEqual({ kind: 'build', skip: 'paused_sites' });
    } finally {
      BUILDINGS.tannery.disabled = false;
    }
    expect((await plan()).scenario.id).toMatch(/^decree:build:b:/);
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
    for (let i = 0; i < 24 && !spy.mock.calls.length; i++) await run(5, 5);
    expect(spy).toHaveBeenCalled();
    // Сразу после отказа: через DECREES.skipMinutes пропуск кончится, и слайм попробует снова.
    expect((await players.getSlime(database, me.id)).afk_state?.decree_skip_until).toBeTruthy();
    await run(2 * 60, 5);
    expect((await outbox(me.userId)).filter((p) => p.key === 'afk.fail_start')).toHaveLength(0);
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

  test('🏗 Стройка: добыча для стройки идёт до нужного числа, а не по 1 штуке за ходку (баг игрока 2026-12-29)', async () => {
    // Территория с рощей (дерево — недостающее для стройки); стройка — на свободной клетке рощи.
    const { rows: [grove] } = await database.query(
      `SELECT c.q, c.r, c.territory_id FROM cells c WHERE c.terrain = 'grove' AND c.territory_id = ANY($1::int[])
          AND NOT EXISTS (SELECT 1 FROM buildings b WHERE b.q = c.q AND b.r = c.r) ORDER BY c.q, c.r LIMIT 1`, [territories.map((t) => t.id)]);
    expect(grove).toBeTruthy();
    const me = await ruler(territories.findIndex((t) => Number(t.id) === Number(grove.territory_id)));
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [me.id, grove.q, grove.r]);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    const site = await land.createBuilding(database, { territoryId: grove.territory_id, q: grove.q, r: grove.r, kind: 'tannery', houseId: me.house_id });
    Object.assign(me, { q: grove.q, r: grove.r });
    await setConstruction(me, 5); // строить кожевню не дорос — только носит
    const mastered = new Set();
    const first = await decreeService.planFor(database, me, { mastered, now: clock.now() });
    expect(first.scenario.id).toMatch(new RegExp(`^decree:build:g:${site.id}:`));
    const resource = first.scenario.id.split(':')[4];
    const need = BUILDINGS.tannery.cost[resource];
    // Первая единица в сумке: сценарий добычи продолжается (тот же id, цель — всё недостающее).
    const going = await decreeService.planFor(database, me, { mastered, counts: { [resource]: 1 }, afkState: { scenario_id: first.scenario.id, step: 1 }, now: clock.now() });
    expect(going.scenario.id).toBe(first.scenario.id);
    expect(going.scenario.steps[1]).toMatchObject({ type: 'gather', resource, until: { kind: 'count', n: need } });
    // Старое правило «несёт нужное — сначала сдать» осталось для того, кто не добывает (снёс со склада, взял вручную).
    const carrying = await decreeService.planFor(database, me, { mastered, counts: { [resource]: 1 }, now: clock.now() });
    expect(carrying.scenario.id).toBe(`decree:build:d:${site.id}`);

    // В АФК слайм сносит на стройку партиями, а не по одной штуке.
    await afkBare(me);
    await run(8 * 60, 5);
    const { rows } = await database.query("SELECT params FROM journal_entries WHERE slime_id = $1 AND type = 'decree.acted' AND params->>'action' = 'deliver'", [me.id]);
    expect(rows.length).toBeGreaterThan(0);
    const firstMoved = Object.values(rows[0].params.moved || {}).reduce((s, n) => s + Number(n), 0);
    expect(firstMoved).toBeGreaterThan(1);
  });

  test('🏗 Стройка: две стройки — слайм не ходит между ними туда-обратно, а доделывает начатое (проверка стенда 2026-12-29)', async () => {
    // Как на стенде: у лугов (21, 33) и у поля (23, 33) по стройке. Луговой нужен лён (растёт на поле),
    // полевой — травы (растут на лугу). С ближайшей стройкой на каждом приходе слайм разворачивался.
    const me = await ruler(1);
    const { rows: free } = await database.query(
      `SELECT c.q, c.r FROM cells c WHERE c.territory_id = $1
          AND NOT EXISTS (SELECT 1 FROM buildings b WHERE b.q = c.q AND b.r = c.r) ORDER BY c.q, c.r LIMIT 2`, [me.territory.id]);
    expect(free).toHaveLength(2);
    const [A, B] = free.map((c) => ({ q: Number(c.q), r: Number(c.r) }));
    const tid = me.territory.id;
    const weaving = await land.createBuilding(database, { territoryId: tid, q: A.q, r: A.r, kind: 'weaving', houseId: me.house_id });
    const hut = await land.createBuilding(database, { territoryId: tid, q: B.q, r: B.r, kind: 'hut', houseId: me.house_id });
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    const realmLand = { cells: [{ ...A, terrain: 'meadow', territory_id: tid }, { ...B, terrain: 'field', territory_id: tid }], border: [], storages: [], stock: {} };
    const plan = (at, afkState = null) => decreeService.planFor(database, { ...me, ...at }, { mastered: new Set(), afkState, now: clock.now(), realmLand, decree: { kind: 'build' } });
    const first = await plan(A);
    expect(first.scenario.id).toBe(`decree:build:g:${weaving.id}:flax:${B.q},${B.r}`);
    // Дошёл до поля — продолжает добывать лён для луговой стройки, а не идёт за травами для полевой.
    expect((await plan(B, { scenario_id: first.scenario.id, step: 1 })).scenario.id).toBe(first.scenario.id);
    // Несёт лён к луговой стройке — не разворачивается на полпути (на клетке полевой).
    const carry = await decreeService.planFor(database, { ...me, ...B }, {
      mastered: new Set(), counts: { flax: 10 }, afkState: { scenario_id: `decree:build:d:${weaving.id}`, step: 0 }, now: clock.now(), realmLand, decree: { kind: 'build' }
    });
    expect(carry.scenario.id).toBe(`decree:build:d:${weaving.id}`);
    // Без начатого дела — по-прежнему ближайшая стройка.
    expect((await plan(B)).scenario.id).toBe(`decree:build:g:${hut.id}:herbs:${A.q},${A.r}`);
  });

  test('/admin_build_site gather: стройка без добываемого на земле страны и указ «🏗 Стройка» без платы; повтор — то же', async () => {
    const { rows: [grove] } = await database.query(
      `SELECT c.territory_id FROM cells c WHERE c.terrain = 'grove' AND c.territory_id = ANY($1::int[])
          AND NOT EXISTS (SELECT 1 FROM buildings b WHERE b.q = c.q AND b.r = c.r) ORDER BY c.q, c.r LIMIT 1`, [territories.map((t) => t.id)]);
    const me = await ruler(territories.findIndex((t) => Number(t.id) === Number(grove.territory_id)));
    const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = String(me.userId);
    try {
      registerAdminHandlers(bot, { database });
      const ctx = createCtx(me.userId);
      ctx.match = 'xyz';
      await bot.sendCommand(ctx, 'admin_build_site', '/admin_build_site xyz');
      expect(ctx.out.replies.at(-1).text).toContain('Синтаксис: /admin_build_site [gather]');
      ctx.match = 'gather';
      await bot.sendCommand(ctx, 'admin_build_site', '/admin_build_site gather');
      expect(ctx.out.replies.at(-1).text).toContain('на площадке нет');
      expect(ctx.out.replies.at(-1).text).toContain('Древесина');
      await bot.sendCommand(ctx, 'admin_build_site', '/admin_build_site gather');
      const { rows: sites } = await database.query("SELECT id FROM buildings WHERE house_id = $1 AND status = 'site'", [me.house_id]);
      expect(sites).toHaveLength(1);
      const stock = await land.siteStock(database, sites[0].id);
      expect(stock.wood || 0).toBe(0);
      expect(stock.hide).toBe(10);
      expect((await decreeService.getDecree(database, me.house_id)).kind).toBe('build');
      const plan = await decreeService.planFor(database, await players.getSlime(database, me.id), { mastered: new Set(), now: clock.now() });
      expect(plan.scenario.id).toMatch(new RegExp(`^decree:build:g:${sites[0].id}:`));
    } finally {
      process.env.ADMIN_IDS = prevAdmins;
    }
  });

  test('🏗 Стройка: у рода несколько строек — причина пропуска «мало практики», а не последней стройки', async () => {
    const me = await ruler(4);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    await tannerySite(me, { wood: 40, stone: 20, hide: 10 }); // ближняя: осталось строить
    // Дальняя: нужны дерево и камень — со складов не взять, добыть негде.
    const far = me.territory.other;
    await land.createBuilding(database, { territoryId: me.territory.id, q: far.q, r: far.r, kind: 'town_hall', houseId: me.house_id });
    await setConstruction(me, 5);
    const cells = [{ q: Number(me.q), r: Number(me.r), terrain: 'riverbank', territory_id: me.territory.id }];
    const plan = await decreeService.planFor(database, me, { mastered: new Set(), now: clock.now(), realmLand: { cells, border: [], storages: [], stock: {} } });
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

  test('📍 Сбор: в списке мест — своё название усадьбы и замок вместо усадьбы (баг игрока 2027-01-02)', async () => {
    const me = await ruler(4);
    const t = me.territory;
    await database.query('DELETE FROM buildings WHERE q = $1 AND r = $2', [t.other.q, t.other.r]); // клетку занимали прошлые тесты
    const manor = await land.createBuilding(database, { territoryId: t.id, q: t.other.q, r: t.other.r, kind: 'manor', houseId: me.house_id });
    await land.setStatus(database, manor.id, 'active', { completedAt: clock.now(), durability: 500 });
    const label = async () => {
      const ctx = createCtx(me.userId);
      await bot.sendCallback(ctx, 'dc:r');
      return ctx.out.edits.at(-1).extra.reply_markup.inline_keyboard.flat().find((b) => b.callback_data === `dc:rm:${manor.id}`).text;
    };
    // Регрессия: без названия и ступени — как было, «Усадьба «<территория>»».
    const { rows: [tr] } = await database.query('SELECT name_ru FROM territories WHERE id = $1', [t.id]);
    expect(await label()).toMatch(new RegExp(`^🏰 Усадьба «${tr.name_ru}» \\(`));
    await database.query("UPDATE buildings SET name = 'Тихий угол', state = state || '{\"level\":2}' WHERE id = $1", [manor.id]);
    expect(await label()).toMatch(/^🏰 Замок «Тихий угол» \(/);
    const { manors } = await decreeService.rallyPoints(database, me.house_id);
    expect(manors[0]).toMatchObject({ look: 'castle', name: 'Тихий угол' });
    // Колокол и сайт берут те же места.
    expect((await require('../../src/services/bellService').points(database, me.house_id))[0]).toMatchObject({ kind: 'manor', look: 'castle', name: 'Тихий угол' });
  });

  /** Усадьба рода на клетке other: статус и прочность — как после недель без содержания. */
  async function brokenManor(me, status, durability) {
    const t = me.territory;
    const b = await land.createBuilding(database, { territoryId: t.id, q: t.other.q, r: t.other.r, kind: 'manor', houseId: me.house_id });
    await land.setStatus(database, b.id, status, { completedAt: clock.now(), durability });
    return b;
  }
  const put = (b, key, n) => database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ($1, $2, 'storage', $3)", [key, n, b.id]);

  test('🏗 Стройка в АФК: усадьбу в запустении содержат и чинят до полной прочности, без освоенных навыков (решение владельца 2026-12-28)', async () => {
    const me = await ruler(3, { mastered: [] });
    const manor = await brokenManor(me, 'neglected', 375);
    for (const [k, n] of [['wood', 30], ['stone', 20], ['clay', 10]]) await put(manor, k, n);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    expect(await decreeService.progressFor(database, me.house_id, 'build')).toEqual({ sites: 0, broken: 1 });
    const ctx = createCtx(me.userId);
    await bot.sendCallback(ctx, 'dc:v:build');
    expect(ctx.out.edits.at(-1).text).toContain('построек под ремонт — 1');
    const plan = await decreeService.planFor(database, me, { mastered: new Set(), now: clock.now() });
    expect(plan.scenario.id).toBe(`decree:build:upkeep:f:${manor.id}:${manor.id}`);
    expect(plan.scenario.steps.map((s) => s.type)).toEqual(['go', 'fetch', 'go', 'restore']);
    await afkBare(me);
    // До починки, не дольше: потом слайм живёт по характеру и собирает своё.
    for (let m = 0; m < 6 * 60 && (await land.getBuilding(database, manor.id)).durability < 500; m++) await run(1);
    expect(await land.getBuilding(database, manor.id)).toMatchObject({ status: 'active', durability: 500 });
    expect(await land.restoreStock(database, manor.id)).toEqual({});
    const { rows } = await database.query("SELECT params FROM journal_entries WHERE slime_id = $1 AND type = 'decree.acted' AND params->>'action' = 'restore'", [me.id]);
    expect(rows.some((r) => r.params.moved?.wood === 10)).toBe(true);
    // Потрачено ровно содержание (10 дерева) и ремонт (8, 8, 4).
    const left = Object.fromEntries((await houseService.listStorage(database, manor.id)).map((i) => [i.type_key, i.quantity]));
    const bag = await items.countByType(database, me.id);
    expect(['wood', 'stone', 'clay'].map((k) => (left[k] || 0) + (bag[k] || 0))).toEqual([12, 12, 6]);
    expect(await decreeService.planFor(database, me, { mastered: new Set(), now: clock.now() })).toEqual({ kind: 'build', skip: 'no_sites' });
    expect((await outbox(me.userId)).filter((p) => String(p.key).startsWith('afk.fail'))).toHaveLength(0);
  });

  test('🏗 Стройка: на складах пусто — сам добывает дерево на содержание запустевшей усадьбы', async () => {
    const { me } = await woodland(3);
    await database.query('DELETE FROM buildings WHERE house_id = $1', [me.house_id]);
    const manor = await brokenManor(me, 'neglected', 375);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    const plan = await decreeService.planFor(database, me, { mastered: new Set(), now: clock.now() });
    expect(plan.scenario.id).toMatch(new RegExp(`^decree:build:upkeep:g:${manor.id}:wood:`));
    await afkBare(me);
    for (let h = 0; h < 72 && (await land.getBuilding(database, manor.id)).status !== 'active'; h++) await run(60, 5);
    expect((await land.getBuilding(database, manor.id)).status).toBe('active');
  });

  test('🏗 Стройка: запустение — раньше ремонта, ремонт — раньше стройплощадки; чужие и на переработке — не цель', async () => {
    const me = await ruler(5);
    await database.query("UPDATE buildings SET status = 'cancelled' WHERE territory_id = $1", [me.territory.id]);
    const plan = async (counts = { wood: 5, stone: 5, clay: 5 }) =>
      (await decreeService.planFor(database, me, { mastered: new Set(), counts, now: clock.now(), decree: { kind: 'build' } }));
    // На клетке — одна постройка: каждой своя.
    const { rows: free } = await database.query('SELECT q, r FROM cells WHERE territory_id = $1 AND (q, r) NOT IN (($2, $3), ($4, $5)) ORDER BY q, r',
      [me.territory.id, me.q, me.r, me.territory.other.q, me.territory.other.r]);
    const make = async (kind, status, durability, houseId = me.house_id) => {
      const at = free.shift();
      const b = await land.createBuilding(database, { territoryId: me.territory.id, q: at.q, r: at.r, kind, houseId });
      await land.setStatus(database, b.id, status, { completedAt: clock.now(), durability });
      return b;
    };
    const site = await land.createBuilding(database, { territoryId: me.territory.id, q: me.q, r: me.r, kind: 'manor', houseId: me.house_id });
    expect((await plan()).scenario.id).toBe(`decree:build:d:${site.id}`); // регрессия: чинить нечего — стройка
    const other = await ruler(6);
    await make('quarry', 'neglected', 50, other.house_id); // чужая
    await make('storage', 'neglected', 50); // на переработке
    expect(BUILDINGS.storage.disabled).toBe(true);
    expect((await plan()).scenario.id).toBe(`decree:build:d:${site.id}`);
    const worn = await make('quarry', 'active', Math.floor(BUILDINGS.quarry.durability / 2));
    expect((await plan()).scenario.id).toBe(`decree:build:repair:d:${worn.id}`);
    // Дальняя, но в запустении — первой.
    const manor = await brokenManor(me, 'neglected', 125);
    expect((await plan()).scenario.id).toBe(`decree:build:upkeep:d:${manor.id}`);
    // Собранного раньше хватает на содержание — дойти и оплатить, даже с пустой сумкой.
    await land.addRestoreStock(database, manor.id, 'wood', 12);
    expect((await plan({})).scenario.id).toBe(`decree:build:upkeep:d:${manor.id}`);
  });

  test('🏗 Стройка: стройка рода на чужой земле — не цель указа (регрессия)', async () => {
    const me = await ruler(2);
    const other = await ruler(6);
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'build', { now: clock.now() }));
    await land.createBuilding(database, { territoryId: other.territory.id, q: other.territory.other.q, r: other.territory.other.r, kind: 'manor', houseId: me.house_id });
    const plan = await decreeService.planFor(database, me, { mastered: new Set(['foraging', 'construction']), now: clock.now() });
    expect(plan).toEqual({ kind: 'build', skip: 'no_sites' });
  });

  test('🐉 Боссы: только подготовленным — бился вручную, оружие и доспех сделал сам со склада, наелся, затем бой (решение владельца 2026-12-21)', async () => {
    const me = await ruler(2);
    const ctx = createCtx(me.userId);
    const raidBoss = require('../../src/services/adminRaidBossService');
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'boss', { now: clock.now() }));
    const plan = () => decreeService.planFor(database, me, { mastered: new Set(['foraging']), now: clock.now() });
    expect(await plan()).toEqual({ kind: 'boss', skip: 'no_bosses' });
    // Экран указа: описание и сколько боссов.
    await bot.sendCallback(ctx, 'dc:v:boss');
    expect(ctx.out.edits.at(-1).text).toContain('Что делают:');
    expect(ctx.out.edits.at(-1).text).toContain('живых боссов на земле страны — 0');

    // Как на стенде — /admin_raid_boss 30: босс на территории слайма; повтор — тот же.
    const r1 = await database.transaction((db) => raidBoss.setRaidBoss(db, me.id, { hp: 30, veteran: false }, clock.now()));
    expect(r1).toMatchObject({ ok: true, created: true, bossKey: 'pack_leader', hp: 30 });
    // Снаряжения нет и добыть негде — указ всё равно не пропускается (решение владельца 2026-12-26);
    // с боссом ещё не бился — тоже не помеха.
    expect((await plan()).scenario.id).toMatch(/^decree:boss:/);
    // /admin_raid_boss veteran — слайм бился с боссом.
    const r2 = await database.transaction((db) => raidBoss.setRaidBoss(db, me.id, { hp: null, veteran: true }, clock.now()));
    expect(r2).toMatchObject({ ok: true, created: false, hp: 30, veteran: true });

    // Склад страны: древесина и кожа на дубину и доспех, три разные еды.
    const st = await storage(me);
    for (const [k, n] of [['wood', 4], ['hide', 3], ['berries', 2], ['baked_mushrooms', 2], ['fried_meat', 2]]) {
      await database.query("INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ($1, $2, 3, 'storage', $3)", [k, n, st.id]);
    }
    expect((await plan()).scenario.id).toBe(`decree:boss:g:sweapon:${st.id}`);
    await bot.sendCallback(ctx, 'dc:v:boss');
    expect(ctx.out.edits.at(-1).text).toContain('живых боссов на земле страны — 1');

    await afkOn(me);
    await run(8 * 60, 5);
    const equipped = (await items.listEquipped(database, me.id)).map((i) => i.type_key).sort();
    expect(equipped).toEqual(['club', 'hide_armor']);
    // Первый босс — тот самый: победив, слайм живёт по характеру и может истощить ягоды — придёт новый (GDD §3.5.7).
    const { rows: [boss] } = await database.query('SELECT defeated_at FROM raid_bosses WHERE territory_id = $1 ORDER BY id LIMIT 1', [me.territory.id]);
    expect(boss.defeated_at).toBeTruthy();
    const { rows: [dmg] } = await database.query('SELECT sum(damage)::int AS n FROM raid_damage WHERE slime_id = $1', [me.id]);
    expect(dmg.n).toBeGreaterThan(0);
    const { rows: acted } = await database.query("SELECT params FROM journal_entries WHERE slime_id = $1 AND type = 'decree.acted'", [me.id]);
    expect(acted.some((e) => e.params.kind === 'boss' && e.params.action === 'raid')).toBe(true);
    // В бой шёл сытым: забрал со склада три разные еды (съел — по лестнице, ступень «Еда»).
    const left = Object.fromEntries((await houseService.listStorage(database, st.id)).map((i) => [i.type_key, i.quantity]));
    for (const k of ['berries', 'baked_mushrooms', 'fried_meat']) expect(left[k] || 0).toBeLessThan(2);
    expect(left.wood || 0).toBe(0);
    expect(left.hide || 0).toBe(0);
    expect((await outbox(me.userId)).filter((p) => String(p.key).startsWith('afk.fail'))).toHaveLength(0);
    // Боссов не осталось (новых, если слайм за это время истощил ягоды, — убрать) — указ пропускается, слайм к своим делам.
    await database.transaction((db) => raidBoss.setRaidBoss(db, me.id, { off: true }, clock.now()));
    expect(await plan()).toEqual({ kind: 'boss', skip: 'no_bosses' });
    // /admin_raid_boss off — живых нет, «уже».
    expect(await database.transaction((db) => raidBoss.setRaidBoss(db, me.id, { off: true }, clock.now()))).toEqual({ ok: true, off: true, removed: 0 });
  });

  test('🐉 Боссы: материалов нет нигде — сам добывает дерево и шкуры и делает дубину и доспех, без освоения навыков (решение владельца 2026-12-25)', async () => {
    const me = await ruler(4);
    // Кости постоянные и не ниже 0,3: на охоте он не наткнётся на босса (шанс 25 %) — иначе убьёт его, и указ встанет.
    const dice = createRng(1);
    fightRng = () => 0.3 + dice.next() * 0.7;
    const raidBoss = require('../../src/services/adminRaidBossService');
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'boss', { now: clock.now() }));
    await database.transaction((db) => raidBoss.setRaidBoss(db, me.id, { hp: 30, veteran: true }, clock.now()));
    const plan = async () => decreeService.planFor(database, await players.getSlime(database, me.id), {
      mastered: new Set(['foraging']), counts: await items.countByType(database, me.id), now: clock.now()
    });

    // Ближайшая территория с рощей — тоже страны.
    const { rows: [grove] } = await database.query(
      `SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
        WHERE c.terrain = 'grove' AND NOT t.is_starter_zone AND t.owner_house_id IS NULL
        ORDER BY abs(c.q - $1) + abs(c.r - $2) + abs(c.q + c.r - $1 - $2), c.q LIMIT 1`, [me.territory.clay.q, me.territory.clay.r]);
    await database.query('UPDATE territories SET owner_house_id = $2 WHERE id = $1', [grove.territory_id, me.house_id]);
    const first = await plan();
    expect(first.scenario.id).toMatch(/^decree:boss:g:mweapon:wood:/);
    expect(first.scenario.steps.map((s) => s.type)).toEqual(['go', 'gather', 'craft', 'equip']);

    await afkOn(me);
    const worn = async () => (await items.listEquipped(database, me.id)).map((i) => i.type_key).sort();
    let hunted = false;
    for (let h = 0; h < 72 && (await worn()).length < 2; h++) {
      // Проверяем порядок дел, а не исход боёв: слайм живуч и бодр.
      await database.query('UPDATE slimes SET hp = 5000, hp_at = $2, fatigue = 0 WHERE id = $1', [me.id, clock.now()]);
      if ((await worn()).join() === 'club' && !hunted) {
        const second = await plan();
        if (second.scenario?.id.startsWith('decree:boss:g:marmor:hide:')) hunted = true;
      }
      await run(60, 5);
    }
    expect(await worn()).toEqual(['club', 'hide_armor']);
    expect(hunted).toBe(true);
    const { rows: skills } = await database.query("SELECT skill FROM slime_skills WHERE slime_id = $1 AND mastered_at IS NOT NULL", [me.id]);
    expect(skills.map((s) => s.skill)).toEqual(expect.not.arrayContaining(['lumbering', 'hunting', 'carpentry']));
    await database.query('UPDATE raid_bosses SET defeated_at = $2 WHERE territory_id = $1 AND defeated_at IS NULL', [me.territory.id, clock.now()]); // не мешать соседним тестам
    expect((await outbox(me.userId)).filter((p) => String(p.key).startsWith('afk.fail'))).toHaveLength(0);
  });

  test('🐉 Боссы: ничего не достать — идёт в бой без снаряжения и голодным (решение владельца 2026-12-26)', async () => {
    const me = await ruler(6);
    const raidBoss = require('../../src/services/adminRaidBossService');
    await database.transaction((db) => raidBoss.setRaidBoss(db, me.id, { hp: 30, veteran: false }, clock.now()));
    const { rows: [boss] } = await database.query('SELECT id FROM raid_bosses WHERE territory_id = $1 AND defeated_at IS NULL', [me.territory.id]);
    // Земля страны — одна голая клетка: ни дерева, ни зверя, ни еды, ни склада.
    const cells = [{ q: Number(me.q), r: Number(me.r), terrain: 'mountain', territory_id: me.territory.id }];
    const p = await decreeService.planFor(database, me, {
      mastered: new Set(), now: clock.now(), decree: { kind: 'boss' }, realmLand: { cells, border: [], storages: [], stock: {} }
    });
    await database.query('UPDATE raid_bosses SET defeated_at = $2 WHERE id = $1', [boss.id, clock.now()]);
    expect(p.scenario.id).toMatch(new RegExp(`^decree:boss:r:${boss.id}:`));
    expect(p.scenario.steps.map((s) => s.type)).toEqual(['go', 'raid']);
  });

  test('🐉 Боссы: одет, а еды нет — собирает или готовит сам, потом бой (решение владельца 2026-12-26)', async () => {
    const me = await ruler(6);
    const raidBoss = require('../../src/services/adminRaidBossService');
    await database.transaction((db) => raidBoss.setRaidBoss(db, me.id, { hp: 30, veteran: false }, clock.now()));
    for (const [k, slot] of [['club', 'weapon'], ['hide_armor', 'armor']]) {
      const { rows: [it] } = await database.query("INSERT INTO items (type_key, quantity, quality, durability, container_type, container_id) VALUES ($1, 1, 3, 40, 'slime', $2) RETURNING id", [k, me.id]);
      await database.transaction((db) => items.equip(db, me.id, it.id, slot));
    }
    const { rows: [meadow] } = await database.query(`SELECT c.q, c.r, c.terrain, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE c.terrain = 'meadow' AND NOT t.is_starter_zone ORDER BY abs(c.q - $1) + abs(c.r - $2) LIMIT 1`, [me.q, me.r]);
    const cells = [{ q: Number(me.q), r: Number(me.r), terrain: 'riverbank', territory_id: me.territory.id }, { ...meadow, territory_id: Number(meadow.territory_id) }];
    const land1 = { cells, border: [], storages: [], stock: {} };
    const plan = (counts, slime = me, realmLand = land1) => decreeService.planFor(database, slime, { mastered: new Set(), counts, now: clock.now(), decree: { kind: 'boss' }, realmLand });
    const first = await plan({});
    expect(first.scenario.id).toMatch(/^decree:boss:f:g:/);
    expect(first.scenario.steps.at(-1).type).toBe('eat');
    expect(first.scenario.steps.filter((s) => ['gather', 'craft'].includes(s.type)).every((s) => s.anySkill)).toBe(true);
    // Сырьё уже в сумке — готовит на месте.
    const cook = await plan({ meat: 1 });
    expect(cook.scenario.steps).toEqual([{ type: 'craft', recipe: 'fried_meat', until: { kind: 'times', n: 1 }, anySkill: true }, { type: 'eat' }]);
    // Сырьё на складе — берёт оттуда, даже если склад дальше 15 клеток.
    const far = { id: 9, q: Number(me.q) + 30, r: Number(me.r), slots: 10, counts: { meat: 2 }, tools: [], refused: [] };
    expect((await plan({}, me, { ...land1, storages: [far] })).scenario.steps.map((s) => s.type)).toEqual(['go', 'fetch', 'craft', 'eat']);
    // Все слоты заняты — в бой.
    const fed = ['berries', 'fried_fish', 'flatbread'].map((food) => ({ food, quality: 3, eaten_at: clock.now().toISOString() }));
    expect((await plan({}, { ...me, food_slots: fed })).scenario.id).toMatch(/^decree:boss:r:/);
    await database.query('UPDATE raid_bosses SET defeated_at = $2 WHERE territory_id = $1 AND defeated_at IS NULL', [me.territory.id, clock.now()]);
  });

  test('🍖 🪵 🏗 без единого освоенного навыка — указ выполняется (решение владельца 2026-12-26)', async () => {
    const { me: base, st } = await woodland(4);
    const me = base;
    await database.query('DELETE FROM slime_skills WHERE slime_id = $1', [me.id]);
    for (const kind of ['food', 'materials']) {
      const p = await decreeService.planFor(database, me, { mastered: new Set(), now: clock.now(), decree: { kind } });
      expect(p.skip).toBeUndefined();
      expect(p.scenario.steps.filter((s) => s.type === 'gather')[0].anySkill).toBe(true);
    }
    await database.transaction((db) => decreeService.issue(db, me.house_id, 'materials', { now: clock.now() }));
    await afkBare(me);
    await run(12 * 60, 5);
    const stored = await houseService.listStorage(database, st.id);
    expect(stored.some((i) => DECREES.materials.includes(i.type_key))).toBe(true);
  });

  test('🐉 Боссы: в АФК бой с боссом — по тактике, раунд в игровую минуту; вручную — по-прежнему 30 с (регрессия startRaid)', async () => {
    const me = await ruler(3);
    const raidBoss = require('../../src/services/adminRaidBossService');
    const r = await database.transaction((db) => raidBoss.setRaidBoss(db, me.id, { hp: 400, veteran: false }, clock.now()));
    const { rows: [b] } = await database.query('SELECT id FROM raid_bosses WHERE territory_id = $1 AND defeated_at IS NULL', [me.territory.id]);
    expect(r.ok).toBe(true);
    const combat = createCombatService({ database, clock });
    const manual = await combat.startRaid(me.id, b.id);
    expect(manual.activity).toMatchObject({ afk: false, tactic: 'block', raid_boss_id: Number(b.id) });
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [me.id]);
    const auto = await combat.startRaid(me.id, b.id, { afk: true, tactic: 'counter' });
    expect(auto.activity).toMatchObject({ afk: true, tactic: 'counter' });
  });

  describe('истощённый запас и рейд-босс (баг игрока 2026-12-26)', () => {
    const raidBoss = require('../../src/services/adminRaidBossService');
    const reserves = require('../../src/repositories/reserves');
    const wood = async (t) => (await reserves.listReserves(database, t)).find((r) => r.resource === 'wood');
    let me;
    let cell;
    beforeEach(async () => {
      me = await ruler(5);
      ({ rows: [cell] } = await database.query(
        `SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
          WHERE c.terrain = 'grove' AND NOT t.is_starter_zone ORDER BY c.q, c.r LIMIT 1`));
      await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [me.id, cell.q, cell.r]);
      await reserves.lockReserve(database, cell.territory_id, 'wood');
      await reserves.setReserve(database, cell.territory_id, 'wood', 0, { depletedAt: clock.now() });
      await reserves.spawnBoss(database, { territoryId: cell.territory_id, resource: 'wood', bossKey: 'old_oak', hp: 600, at: clock.now() });
    });
    afterEach(async () => {
      await database.query('DELETE FROM raid_bosses WHERE territory_id = $1', [cell.territory_id]);
      await database.query('DELETE FROM territory_reserves WHERE territory_id = $1', [cell.territory_id]);
    });

    test('/admin_raid_boss off: истощённый запас снова полный, неистощённый — не тронут', async () => {
      await reserves.lockReserve(database, cell.territory_id, 'mushrooms');
      await reserves.setReserve(database, cell.territory_id, 'mushrooms', 1);
      await reserves.spawnBoss(database, { territoryId: cell.territory_id, resource: 'mushrooms', bossKey: 'thorn_giant', hp: 400, at: clock.now() });
      const r = await database.transaction((db) => raidBoss.setRaidBoss(db, me.id, { off: true }, clock.now()));
      expect(r).toEqual({ ok: true, off: true, removed: 2 });
      const w = await wood(cell.territory_id);
      expect(w.max).toBeGreaterThan(0);
      expect(w.amount).toBe(w.max);
      expect((await reserves.listReserves(database, cell.territory_id)).find((x) => x.resource === 'mushrooms').amount).toBe(1);
    });

    test('миграция 0062: снятый командой босс возвращается с тем же здоровьем; побеждённый в бою — нет', async () => {
      const sql = require('fs').readFileSync(require('path').join(__dirname, '../../sql/migrations/0062_revive_removed_bosses.sql'), 'utf-8');
      // Миграция идёт по всей базе — откатываем, чтобы не оживить боссов соседних тестов.
      const undo = new Error('undo');
      await expect(database.transaction(async (db) => {
        await db.query('UPDATE raid_bosses SET hp = 316, defeated_at = $2 WHERE territory_id = $1', [cell.territory_id, clock.now()]);
        await db.query(sql);
        await db.query(sql); // повтор ничего не меняет
        const alive = await reserves.listAliveBosses(db, cell.territory_id);
        expect(alive.map((b) => [b.boss_key, b.hp])).toEqual([['old_oak', 316]]);
        await db.query('UPDATE raid_bosses SET hp = 0, defeated_at = $2 WHERE territory_id = $1', [cell.territory_id, clock.now()]);
        await db.query(sql);
        expect(await reserves.listAliveBosses(db, cell.territory_id)).toEqual([]);
        throw undo;
      })).rejects.toBe(undo);
    });
  });

  test('/admin_raid_boss: синтаксис, босс на территории слайма, veteran, повтор — то же, off; не админу — тишина', async () => {
    const me = await ruler(4);
    const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = String(me.userId);
    try {
      registerAdminHandlers(bot, { database });
      const ctx = createCtx(me.userId);
      ctx.match = 'abc';
      await bot.sendCommand(ctx, 'admin_raid_boss', '/admin_raid_boss abc');
      expect(ctx.out.replies.at(-1).text).toContain('Синтаксис: /admin_raid_boss');
      ctx.match = '50 veteran';
      await bot.sendCommand(ctx, 'admin_raid_boss', '/admin_raid_boss 50 veteran');
      expect(ctx.out.replies.at(-1).text).toContain('проснулся Вожак стаи');
      expect(ctx.out.replies.at(-1).text).toContain('50/50');
      expect(ctx.out.replies.at(-1).text).toContain('бившимся с этим боссом');
      await bot.sendCommand(ctx, 'admin_raid_boss', '/admin_raid_boss 50 veteran');
      expect(ctx.out.replies.at(-1).text).toContain('уже живёт');
      const { rows } = await database.query('SELECT id FROM raid_bosses WHERE territory_id = $1 AND defeated_at IS NULL', [me.territory.id]);
      expect(rows).toHaveLength(1);
      expect((await database.query('SELECT damage FROM raid_damage WHERE slime_id = $1', [me.id])).rows).toEqual([{ damage: 0 }]);
      ctx.match = 'off';
      await bot.sendCommand(ctx, 'admin_raid_boss', '/admin_raid_boss off');
      expect(ctx.out.replies.at(-1).text).toContain('сняты: 1');
      await bot.sendCommand(ctx, 'admin_raid_boss', '/admin_raid_boss off');
      expect(ctx.out.replies.at(-1).text).toContain('снимать нечего');

      const { slime: other } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'O', language: 'ru' });
      expect(other).toBeTruthy();
      const octx = createCtx(nextUser);
      octx.match = '';
      await bot.sendCommand(octx, 'admin_raid_boss');
      expect(octx.out.replies).toHaveLength(0);
    } finally {
      process.env.ADMIN_IDS = prevAdmins ?? '';
    }
  });

  test('/admin_raid_boss near: босс на ближайшей территории вне страны слайма, повтор — тот же, off near — снят (карта района, GDD §15.5)', async () => {
    const me = await ruler(4);
    const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = String(me.userId);
    try {
      registerAdminHandlers(bot, { database });
      const ctx = createCtx(me.userId);
      const aliveIds = async () => (await database.query('SELECT id FROM raid_bosses WHERE defeated_at IS NULL')).rows.map((x) => Number(x.id));
      const before = await aliveIds();
      ctx.match = 'near 40';
      await bot.sendCommand(ctx, 'admin_raid_boss', '/admin_raid_boss near 40');
      expect(ctx.out.replies.at(-1).text).toMatch(/На территории «.+» вне страны слайма проснулся .+ · ❤️ 40\/40 — клетка \(\d+, \d+\), шагов: \d/);
      const { rows } = await database.query(
        `SELECT b.territory_id, t.owner_house_id FROM raid_bosses b JOIN territories t ON t.id = b.territory_id
          WHERE b.defeated_at IS NULL AND NOT (b.id = ANY($1))`, [before]);
      expect(rows).toHaveLength(1);
      expect(Number(rows[0].owner_house_id)).not.toBe(Number(me.house_id)); // не земля страны слайма
      expect(Number(rows[0].territory_id)).not.toBe(Number(me.territory.id));
      await bot.sendCommand(ctx, 'admin_raid_boss', '/admin_raid_boss near 40');
      expect(ctx.out.replies.at(-1).text).toContain('уже живёт');
      expect((await aliveIds()).length).toBe(before.length + 1);
      ctx.match = 'off near';
      await bot.sendCommand(ctx, 'admin_raid_boss', '/admin_raid_boss off near');
      expect(ctx.out.replies.at(-1).text).toContain('сняты: 1');
      await bot.sendCommand(ctx, 'admin_raid_boss', '/admin_raid_boss off near');
      expect(ctx.out.replies.at(-1).text).toContain('снимать нечего');
    } finally {
      process.env.ADMIN_IDS = prevAdmins ?? '';
    }
  });

  test('/admin_finish: ремесло по указу кончается сразу — дубина в сумке без 10 мин ожидания; свободному — отказ', async () => {
    const me = await ruler(5);
    const finish = require('../../src/services/adminFinishService');
    expect(await database.transaction((db) => finish.finishActivity(db, me.id, clock.now()))).toEqual({ ok: false, reason: 'idle' });
    await items.addToInventory(database, me.id, { typeKey: 'wood', quantity: 4 });
    await activity.startCraft(me.id, 'club');
    expect(await database.transaction((db) => finish.finishActivity(db, me.id, clock.now()))).toEqual({ ok: true, type: 'craft' });
    while (await scheduler.runOnce()) { /* созревшее окончание ремесла */ }
    const s = await players.getSlime(database, me.id);
    expect(s.activity).toBeNull();
    expect((await items.listInventory(database, me.id)).some((i) => i.type_key === 'club')).toBe(true);

    // Команда: синтаксис и ответ.
    const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = String(me.userId);
    try {
      registerAdminHandlers(bot, { database });
      const ctx = createCtx(me.userId);
      ctx.match = 'x';
      await bot.sendCommand(ctx, 'admin_finish', '/admin_finish x');
      expect(ctx.out.replies.at(-1).text).toContain('Синтаксис: /admin_finish');
      ctx.match = '';
      await bot.sendCommand(ctx, 'admin_finish');
      expect(ctx.out.replies.at(-1).text).toContain('ничем не занят');
    } finally {
      process.env.ADMIN_IDS = prevAdmins ?? '';
    }
  });
});
