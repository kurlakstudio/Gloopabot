'use strict';

// Дорога домой (GDD §3.5.8) и «⚓ Стоять здесь» (§3.5.9): последние силы, гость, порог сна с дорогой,
// «выбился из сил», нанятый ходит на смену и возвращается. Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createCombatService } = require('../../src/services/combatService');
const { createAfkService } = require('../../src/services/afkService');
const { createPvpService } = require('../../src/services/pvpService');
const { createScheduler } = require('../../src/worker/scheduler');
const { ensurePlayer } = require('../../src/services/playerService');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerLifeHandlers } = require('../../src/handlers/life-handlers');
const { registerAfkHandlers } = require('../../src/handlers/afk-handlers');
const { renderButtons } = require('../../src/worker/sender');
const houseService = require('../../src/services/houseService');
const bedService = require('../../src/services/bedService');
const jobService = require('../../src/services/jobService');
const players = require('../../src/repositories/players');
const jobsRepo = require('../../src/repositories/jobs');
const world = require('../../src/repositories/world');
const hex = require('../../src/sim/hex');
const { findPath } = require('../../src/sim/pathfind');
const { BUILDINGS } = require('../../src/constants/buildings');
const { JOBS } = require('../../src/constants/jobs');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { createFakeBot, createCtx } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const MIN = 60000;

describeDb('дорога домой и «Стоять здесь» (PostgreSQL)', () => {
  let clock;
  let s; // сервисы и планировщик
  let at; // at[n] — луг в n шагах от at[0] по прямому пути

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
    const terrainAt = await world.loadTerrainMap(database);
    const { rows } = await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND c.terrain IN ('field', 'meadow') ORDER BY c.territory_id, c.q, c.r`);
    for (const h of rows) {
      const pick = [0, 2, 3, 7].map((n) => rows.find((c) => hex.distance(h, c) === n && (n === 0 || findPath(c, h, terrainAt)?.path.length === n)));
      if (pick.every(Boolean)) { at = { 0: pick[0], 2: pick[1], 3: pick[2], 7: pick[3] }; break; }
    }
  });
  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  function setup(start = NEUTRAL_TIME) {
    clock = createFakeClock(start);
    const rng = { next: () => 0.99 };
    const movement = createMovementService({ database, clock, random: () => 0.99 });
    const activity = createActivityService({ database, clock, rngFor: () => rng });
    const combat = createCombatService({ database, clock, rng });
    const afk = createAfkService({ database, clock, movement, activity, combat, random: () => 0 });
    const pvp = createPvpService({ database, clock, combat, rng });
    const scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: {
        ...BACKGROUND_NOOP, [movement.STEP_EVENT]: movement.handleStepEvent, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent,
        [combat.REVIVE_EVENT]: combat.handleReviveEvent, [combat.TURN_EVENT]: combat.handleTurnEvent, [combat.SEARCH_EVENT]: combat.handleSearchEvent, [afk.THINK_EVENT]: afk.handleThinkEvent, [pvp.TURN_EVENT]: pvp.handleTurnEvent
      }
    });
    s = { movement, activity, combat, afk, pvp, scheduler };
  }
  beforeEach(async () => {
    setup();
    await database.query('UPDATE slimes SET afk = false, hold = false, autoplay_since = NULL, activity = NULL, activity_event_id = NULL');
    await database.query('DELETE FROM scheduled_events; DELETE FROM outbox; DELETE FROM shelters; DELETE FROM jobs; DELETE FROM buildings');
  });

  let user = 91000;
  async function newSlime(cell, fatigue = 0) {
    const { slime } = await ensurePlayer(database, { userId: ++user, firstName: 'T', language: 'ru' });
    const food = ['berries', 'fried_fish', 'flatbread'].map((f) => ({ food: f, quality: 3, eaten_at: clock.now().toISOString() }));
    await database.query('UPDATE slimes SET q = $2, r = $3, fatigue = $4, food_slots = $5 WHERE id = $1', [slime.id, cell.q, cell.r, fatigue, JSON.stringify(food)]);
    await database.query(`UPDATE users SET tutorial = '{"steps":{},"skipped":"2026-01-01"}' WHERE user_id = $1`, [user]);
    return { ...(await players.getSlime(database, slime.id)), userId: user };
  }
  async function building(slime, kind, cell) {
    const { rows: [b] } = await database.query(
      "INSERT INTO buildings (territory_id, q, r, kind, house_id, status) VALUES ($1, $2, $3, $4, $5, 'active') RETURNING *",
      [cell.territory_id, cell.q, cell.r, kind, slime.house_id]
    );
    return b;
  }
  const settle = (slime, b) => database.query('INSERT INTO shelters (slime_id, building_id) VALUES ($1, $2)', [slime.id, b.id]);
  const get = (slime) => players.getSlime(database, slime.id);
  const keys = async (slime) => (await database.query('SELECT payload FROM outbox WHERE chat_id = $1 ORDER BY id', [slime.userId])).rows.map((r) => r.payload);
  async function run(minutes, step = 5) {
    for (let t = 0; t < minutes; t += step) {
      clock.advance(step * MIN);
      while (await s.scheduler.runOnce()) { /* созревшие события */ }
    }
  }

  test('«выбился из сил»: одно сообщение с кнопками; последние силы — вдвое медленнее, без усталости; дома засыпает', async () => {
    const slime = await newSlime(at[3], 99.9);
    const hut = await building(slime, 'hut', at[0]);
    await settle(slime, hut);
    await s.movement.startMove(slime.id, at[2]); // последний обычный путь: приходит на 100
    await run(300);
    let me = await get(slime);
    expect(Number(me.fatigue)).toBe(100);
    const weary = (await keys(slime)).filter((p) => p.key === 'bed.weary');
    expect(weary).toHaveLength(1);
    const labels = renderButtons(weary[0], 'ru').inline_keyboard.flat();
    expect(labels.map((b) => b.callback_data)).toEqual([`a:bed:home@${slime.id}`, `a:sleep@${slime.id}`]); // ближайшее — оно же дом
    expect(labels[0].text).toMatch(/^🏠 Домой и спать: .+ · 2 кл\. · ~0:\d\d ч$/);
    expect(await bedService.noteWeary(database, slime.id, clock.now())).toBe(false); // повтора нет

    await s.movement.goToBed(slime.id, 'home');
    me = await get(slime);
    expect(me.activity).toMatchObject({ type: 'move', weary: true, bed: {} });
    const firstMs = new Date(me.activity.next_at) - new Date(me.activity.step_at);
    expect(firstMs).toBeGreaterThanOrEqual(18 * MIN); // 10-минутный шаг вдвое дольше (сезон и погода — чуть быстрее)
    await run(60);
    me = await get(slime);
    expect(me).toMatchObject({ q: at[0].q, r: at[0].r, weary_at: null });
    expect(me.activity).toMatchObject({ type: 'sleep', shelter: true });
    expect(Number(me.fatigue)).toBe(100);
    expect((await keys(slime)).filter((p) => p.key === 'move.arrived')).toHaveLength(1); // только обычный путь
    await run(5 * 60);
    me = await get(slime);
    expect(Number(me.fatigue)).toBe(0);
    expect(me.rested_until).not.toBeNull();
  });

  test('последние силы на любую цель: шаг вдвое дольше, 6 клеток на всё время до сна; потом — только в постель', async () => {
    const slime = await newSlime(at[3], 100);
    await settle(slime, await building(slime, 'hut', at[0]));
    const far = await newSlime(at[7], 100);
    await expect(s.movement.startMove(far.id, at[0])).rejects.toMatchObject({ code: 'too_far' }); // 7 клеток
    await s.movement.startMove(slime.id, at[0]);
    let me = await get(slime);
    expect(me.activity).toMatchObject({ type: 'move', weary: true });
    expect(new Date(me.activity.next_at) - new Date(me.activity.step_at)).toBeGreaterThanOrEqual(18 * MIN);
    await run(120);
    me = await get(slime);
    expect(me).toMatchObject({ q: at[0].q, r: at[0].r, activity: null }); // дошёл, но не лёг — шёл не спать
    expect(Number(me.fatigue)).toBe(103);
    await s.movement.startMove(slime.id, at[3]);
    await run(120);
    me = await get(slime);
    expect(Number(me.fatigue)).toBe(106);
    await expect(s.movement.startMove(slime.id, at[0])).rejects.toMatchObject({ code: 'exhausted' }); // запас вышел
    await s.movement.goToBed(slime.id, 'home');
    await run(90);
    expect((await get(slime)).activity).toMatchObject({ type: 'sleep', shelter: true });
    await run(6 * 60);
    expect(Number((await get(slime)).fatigue)).toBe(0);
  });

  test('в АФК без сил просто так не идёт', async () => {
    const slime = await newSlime(at[3], 100);
    await database.query('UPDATE slimes SET afk = true WHERE id = $1', [slime.id]);
    await expect(s.movement.startMove(slime.id, at[2])).rejects.toMatchObject({ code: 'exhausted' });
    await database.query('UPDATE slimes SET afk = false WHERE id = $1', [slime.id]);
  });

  test('после сна самоиграйка — через 15 минут, после других дел — через час', async () => {
    setup(new Date()); // last_busy_at пишет база
    const slime = await newSlime(at[3], 10);
    await database.query("UPDATE slimes SET last_busy_at = now() + interval '1 day' WHERE id <> $1", [slime.id]); // слаймы других тестов
    const since = async () => (await get(slime)).autoplay_since;
    await players.touchBusy(database, slime.id);
    await s.afk.autoplayTick(new Date(Date.now() + 16 * MIN));
    expect(await since()).toBeNull();
    await database.transaction(async (db) => bedService.beginSleep(db, await players.getSlime(db, slime.id, { forUpdate: true }), clock.now()));
    await run(5 * 60);
    expect((await get(slime)).activity).toBeNull();
    await s.afk.autoplayTick(new Date(Date.now() + 14 * MIN));
    expect(await since()).toBeNull();
    await s.afk.autoplayTick(new Date(Date.now() + 16 * MIN));
    expect(await since()).not.toBeNull();
  });

  test('без сил дальше 6 клеток — кнопки нет; «Стоп» отменяет и путь, и сон', async () => {
    const slime = await newSlime(at[7], 100);
    await settle(slime, await building(slime, 'hut', at[0]));
    expect(await bedService.bedOptions(database, slime, clock.now())).toEqual([]);
    await expect(s.movement.goToBed(slime.id, 'home')).rejects.toMatchObject({ code: 'no_bed' });
    await expect(s.movement.startMove(slime.id, at[0], { bed: {} })).rejects.toMatchObject({ code: 'too_far' });
    await database.query('UPDATE slimes SET fatigue = 90 WHERE id = $1', [slime.id]);
    await s.movement.goToBed(slime.id, 'home');
    await s.movement.stop(slime.id);
    await run(600, 30);
    expect(await get(slime)).toMatchObject({ q: at[7].q, r: at[7].r, activity: null });
  });

  test('гость: спит в ближайшем убежище рода с отдыхом, своё не меняется; место заняли — рядом, с причиной', async () => {
    const slime = await newSlime(at[3], 95);
    const hut = await building(slime, 'hut', at[0]);
    await s.movement.goToBed(slime.id, 'near');
    await run(90);
    expect((await get(slime)).activity).toMatchObject({ type: 'sleep', shelter: true, guest: Number(hut.id) });
    expect(await houseService.occupants(database, hut.id, clock.now())).toBe(1); // гость занимает место
    expect(await houseService.shelterOf(database, slime.id)).toBeNull();
    await run(5 * 60);
    expect((await get(slime)).rested_until).not.toBeNull();
    expect(await houseService.occupants(database, hut.id, clock.now())).toBe(0);

    // Пока шёл, все места заняли.
    await database.query('UPDATE slimes SET q = $2, r = $3, fatigue = 95 WHERE id = $1', [slime.id, at[3].q, at[3].r]);
    await s.movement.goToBed(slime.id, 'near');
    for (let i = 0; i < BUILDINGS.hut.shelter.capacity; i++) await settle(await newSlime(at[0]), hut);
    await run(90);
    expect((await get(slime)).activity).toMatchObject({ type: 'sleep', shelter: false });
    expect((await keys(slime)).map((p) => p.key)).toContain('bed.no_room');
    expect(await bedService.bedOptions(database, { ...slime, q: at[3].q, r: at[3].r }, clock.now())).toEqual([]);
  });

  test('АФК: уходит спать заранее и засыпает, хотя дошёл с усталостью меньше 90; настройка «Где спать»', async () => {
    const slime = await newSlime(at[7], 0);
    await settle(slime, await building(slime, 'hut', at[0]));
    await s.afk.addPreset(slime.id, 'forage_eat', 'x');
    const think = async (fatigue) => {
      await database.query('UPDATE slimes SET afk = true, activity = NULL, activity_event_id = NULL, q = $3, r = $4, fatigue = $2 WHERE id = $1', [slime.id, fatigue, at[7].q, at[7].r]);
      await s.afk.think(slime.id);
      return (await get(slime)).activity?.type ?? null;
    };
    expect(await think(85)).toBeNull();     // «близко» — до 6 клеток: 7 — далеко
    expect(await think(91)).toBe('sleep');  // спит где стоит
    await s.afk.setReaction(slime.id, 'sleepPlace', 'home');
    expect(await think(70)).toBeNull();
    expect(await think(82)).toBe('move');   // порог — 90 минус дорога (≈ 10)
    await database.query('UPDATE slimes SET fatigue = 70 WHERE id = $1', [slime.id]); // дойдёт отдохнувшим сильнее порога
    await run(120);
    expect((await get(slime)).activity).toMatchObject({ type: 'sleep', shelter: true });
    expect(await keys(slime)).toEqual([]);
  });

  test('«Стоять здесь»: не бродит и спит на месте; ручное действие режим не снимает; АФК и он — что-то одно', async () => {
    setup(new Date()); // last_busy_at пишет база
    const slime = await newSlime(at[3]);
    await settle(slime, await building(slime, 'hut', at[0]));
    await database.query("UPDATE slimes SET temperament = 'tourist' WHERE id = $1", [slime.id]);
    expect(await s.afk.setHold(slime.id, true)).toEqual({ hold: true, afkOff: false });
    await run(5 * 60);
    expect(await get(slime)).toMatchObject({ q: at[3].q, r: at[3].r, hold: true, activity: null });
    await database.query('UPDATE slimes SET fatigue = 90 WHERE id = $1', [slime.id]);
    await run(20);
    expect((await get(slime)).activity).toMatchObject({ type: 'sleep', shelter: false }); // домой не пошёл
    await run(5 * 60);

    // Игрок перевёл на другую клетку: стоит там; забота о себе вернулась через 15 минут.
    await players.touchBusy(database, slime.id);
    await s.movement.startMove(slime.id, at[2]);
    await run(120);
    expect(await get(slime)).toMatchObject({ q: at[2].q, r: at[2].r, hold: true, autoplay_since: null });
    expect((await keys(slime)).map((p) => p.key)).toContain('move.arrived'); // это был ход игрока
    await s.afk.autoplayTick(new Date(Date.now() + 14 * MIN));
    expect((await get(slime)).autoplay_since).toBeNull();
    await s.afk.autoplayTick(new Date(Date.now() + 16 * MIN));
    expect((await get(slime)).autoplay_since).not.toBeNull();
    await run(3 * 60);
    expect(await get(slime)).toMatchObject({ q: at[2].q, r: at[2].r });

    await s.afk.addPreset(slime.id, 'forage_eat', 'x');
    await database.query("INSERT INTO slime_skills (slime_id, skill, practice, mastered_at) VALUES ($1, 'foraging', 5, now()) ON CONFLICT (slime_id, skill) DO UPDATE SET mastered_at = now()", [slime.id]);
    const sc = (await get(slime)).behavior.scenarios[0];
    if (!sc.enabled) await s.afk.toggleScenario(slime.id, sc.id);
    await s.afk.setAfk(slime.id, true);
    expect(await get(slime)).toMatchObject({ afk: true, hold: false });
    expect(await s.afk.setHold(slime.id, true)).toEqual({ hold: true, afkOff: true });
    expect(await get(slime)).toMatchObject({ afk: false, hold: true });
    await s.afk.setHold(slime.id, false);
    expect(await get(slime)).toMatchObject({ hold: false, autoplay_since: null });
  });

  test('«Стоять здесь», нанятый: уходит на смену, отрабатывает норму и возвращается на место', async () => {
    setup(new Date());
    const slime = await newSlime(at[3]);
    const manor = await building(slime, 'manor', at[0]);
    const job = await database.transaction((db) => jobService.openVacancy(db, slime, manor.id));
    await database.transaction((db) => jobService.hireOwn(db, slime, job.id, slime.id, clock.now()));
    await s.afk.setHold(slime.id, true);
    let worked = false;
    for (let h = 0; h < 23; h++) {
      await run(60, 10);
      worked = worked || (await get(slime)).activity?.type === 'shift';
    }
    expect(worked).toBe(true);
    expect(Number((await jobsRepo.getJob(database, job.id)).day_minutes)).toBe(JOBS.quotaMinutes);
    expect(await get(slime)).toMatchObject({ q: at[3].q, r: at[3].r, hold: true });
  });

  describe('ночлег на рабочем месте (GDD §3.14.8, решение владельца 2026-12-26)', () => {
    /** Слайм нанят в постройке kind чужого рода на клетке cell; opts — status, own (род самого слайма). */
    async function hired(slime, kind, cell, { own = false } = {}) {
      const owner = own ? slime : await newSlime(at[3]);
      const b = await building(owner, kind, cell);
      const { rows: [job] } = await database.query(
        "INSERT INTO jobs (building_id, house_id, post, min_practice, salary_coin, salary_amount, slime_id, hired_at, day_started_at) VALUES ($1, $2, 'warden', 0, 'copper_coin', 0, $3, $4, $4) RETURNING *",
        [b.id, owner.house_id, slime.id, clock.now()]);
      return { b, job, owner };
    }
    const sleep = (slime) => s.activity.startSleep(slime.id);

    test('спит как в шалаше: скорость и отдых +10 %; своё убежище не появляется', async () => {
      const slime = await newSlime(at[0], 50);
      const { b } = await hired(slime, 'tannery', at[0]);
      await sleep(slime);
      expect((await get(slime)).activity).toMatchObject({ type: 'sleep', shelter: true, work: Number(b.id), minutes: 120 }); // 50 / 25 в час
      await run(125);
      const me = await get(slime);
      expect(Number(me.fatigue)).toBe(0);
      expect(Number(me.rest_bonus)).toBeCloseTo(0.1);
      expect(new Date(me.rested_until) > clock.now()).toBe(true);
      expect(await houseService.shelterOf(database, slime.id)).toBeNull();
    });

    test('не нанят, на другой клетке или постройка в запустении — где придётся', async () => {
      const slime = await newSlime(at[0], 50);
      const { b, job } = await hired(slime, 'tannery', at[0]);
      await database.query("UPDATE buildings SET status = 'neglected' WHERE id = $1", [b.id]);
      expect(await houseService.workBedOf(database, slime.id)).toBeNull();
      await database.query("UPDATE buildings SET status = 'active' WHERE id = $1", [b.id]);
      expect(await houseService.workBedOf(database, slime.id)).toMatchObject({ building_id: Number(b.id), kind: 'tannery' });
      await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, at[2].q, at[2].r]);
      await sleep(slime);
      expect((await get(slime)).activity).toMatchObject({ shelter: false, minutes: 150 });
      await s.activity.stop(slime.id);
      await database.query('UPDATE slimes SET q = $2, r = $3, fatigue = 50 WHERE id = $1', [slime.id, at[0].q, at[0].r]);
      await database.query('UPDATE jobs SET slime_id = NULL WHERE id = $1', [job.id]);
      await sleep(slime);
      expect((await get(slime)).activity).toMatchObject({ shelter: false });
    });

    test('регрессия: своё место в усадьбе на той же клетке лучше — спит в нём', async () => {
      const slime = await newSlime(at[0], 60);
      const { b } = await hired(slime, 'manor', at[0], { own: true });
      await settle(slime, b);
      await sleep(slime);
      const { activity } = await get(slime);
      expect(activity).toMatchObject({ shelter: true, minutes: 120 }); // 60 / 30 в час
      expect(activity.work).toBeUndefined();
    });

    test('АФК: своё убежище — первым; нет его или далеко — рабочее место до 6 клеток', async () => {
      const slime = await newSlime(at[3], 92);
      const { b } = await hired(slime, 'tannery', at[0]);
      const bed = () => bedService.shelterForBed(database, slime, {}, clock.now());
      expect(await bed()).toMatchObject({ q: at[0].q, r: at[0].r });
      const hut = await building(slime, 'hut', at[2]);
      await settle(slime, hut);
      expect(await bed()).toMatchObject({ q: at[2].q, r: at[2].r });
      await database.query('DELETE FROM shelters WHERE slime_id = $1', [slime.id]);
      expect(await bedService.shelterForBed(database, slime, { sleepPlace: { action: 'here' } }, clock.now()).then((x) => require('../../src/sim/bed').bedAction({ fatigue: 92, here: slime, shelter: x, reactions: { sleepPlace: { action: 'here' } } }))).toEqual({ type: 'sleep' });
      // Дошёл сам и уснул на рабочем месте.
      expect((await bedService.bedOptions(database, slime, clock.now())).map((x) => [x.where, x.kind])).toContainEqual(['work', 'tannery']);
      expect(await s.movement.goToBed(slime.id, 'work')).toEqual({ sleeping: false });
      for (let i = 0; i < 40 && (await get(slime)).activity?.type !== 'sleep'; i++) await run(5);
      expect(await get(slime)).toMatchObject({ q: at[0].q, r: at[0].r, activity: { type: 'sleep', shelter: true, work: Number(b.id) } });
    });

    test('экраны: кнопки и строка ночлега; у модели сайта — те же', async () => {
      const slime = await newSlime(at[0], 50);
      await hired(slime, 'tannery', at[0]);
      const bot = createFakeBot();
      const screen = registerSlimeHandlers(bot, { database, movement: s.movement, activity: s.activity });
      registerLifeHandlers(bot, { database, ...s, ...screen });
      const ctx = createCtx(slime.userId);
      const labels = () => ctx.out.edits.at(-1).extra.reply_markup.inline_keyboard.flat().map((x) => x.text);
      await bot.sendCallback(ctx, 'm:work');
      expect(ctx.out.edits.at(-1).text).toContain('Ночлег на рабочем месте: ');
      expect(labels().some((x) => x.startsWith('🛏 Поспать на рабочем месте ('))).toBe(true);
      const { workModel } = require('../../src/views/workView');
      const m = await workModel(database, await get(slime), { now: clock.now() });
      expect(m.shelter).toMatchObject({ kind: 'tannery', here: true, work: true });
      expect(m.actions.find((x) => x.name === 'sleep')).toEqual({ name: 'sleep', shelter: true, work: true, kind: 'tannery', hasShelter: true });
      await bot.sendCallback(ctx, 'a:sleep');
      expect(ctx.out.edits.at(-1).text).toContain('Спит на рабочем месте');
      // Далеко от работы и без убежища — кнопка пути; усталому — «на работу и спать».
      await s.activity.stop(slime.id);
      await database.query('UPDATE slimes SET q = $2, r = $3, fatigue = 40 WHERE id = $1', [slime.id, at[3].q, at[3].r]);
      await bot.sendCallback(ctx, 'm:work');
      expect(labels().some((x) => x.startsWith('🧭 Идти на рабочее место ('))).toBe(true);
      await database.query('UPDATE slimes SET fatigue = 92 WHERE id = $1', [slime.id]);
      await bot.sendCallback(ctx, 'm:work');
      expect(labels().some((x) => x.startsWith('💼 На работу и спать: '))).toBe(true);
    });
  });

  test('бот: «Дела» усталого — «Домой и спать», нажатие ведёт в постель; «⚓» на экране слайма', async () => {
    const slime = await newSlime(at[3], 92);
    await settle(slime, await building(slime, 'hut', at[0]));
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement: s.movement, activity: s.activity });
    registerLifeHandlers(bot, { database, ...s, ...screen });
    registerAfkHandlers(bot, { database, afk: s.afk, ...screen });
    const ctx = createCtx(slime.userId);
    const data = () => ctx.out.edits.at(-1).extra.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
    await bot.sendCallback(ctx, 'm:work');
    expect(data()).toEqual(expect.arrayContaining(['a:bed:home', 'a:sleep']));
    expect(data()).not.toContain('a:bed:near');
    await bot.sendCallback(ctx, 'a:bed:home');
    expect(ctx.out.answers.at(-1)).toContain('Ползу спать');
    expect((await get(slime)).activity).toMatchObject({ type: 'move', bed: {} });
    await bot.sendCallback(ctx, 's:hold');
    expect(ctx.out.answers.at(-1)).toContain('Стою тут');
    expect(ctx.out.edits.at(-1).text).toContain('⚓ Стоит здесь');
    expect((await get(slime)).activity).toMatchObject({ type: 'move', bed: {} }); // путь, заданный игроком, доходит
    await bot.sendCallback(ctx, 'k:rs');
    expect(ctx.out.edits.at(-1).text).toContain('всегда дома');
  });

  test('после ПК самоиграйка и «Стоять здесь» продолжаются (раньше слайм замирал)', async () => {
    const a = await newSlime(at[3]);
    const b = await newSlime(at[3]);
    await s.afk.setHold(b.id, true);
    await database.query('DELETE FROM scheduled_events');
    await s.pvp.attack(a.id, b.id);
    await run(120, 1);
    const me = await get(b);
    expect(me.activity?.type).not.toBe('pvp');
    const { rows } = await database.query("SELECT 1 FROM scheduled_events WHERE type = 'slime.think' AND status = 'pending' AND payload->>'slimeId' = $1::text", [b.id]);
    expect(rows.length).toBeGreaterThan(0);
  });
});
