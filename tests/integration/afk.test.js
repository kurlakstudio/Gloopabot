// Интеграция слоя 3: АФК-режим — слайм живёт сам по сценариям (техдизайн слоя 3).
// Нужна DATABASE_URL_TEST (все таблицы в ней очищаются!). Без неё — пропуск.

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
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { AFK } = require('../../src/constants/afk');
const { minutesToMs } = require('../../src/sim/time');
const { renderMessage } = require('../../src/worker/sender');

const { BACKGROUND_NOOP } = require('../utils/background-events');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const MIN = 60 * 1000;

describeDb('слой 3: АФК (PostgreSQL)', () => {
  let clock;
  let afk;
  let activity;
  let scheduler;
  let meadow;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.INSPIRATION_MODE = 'test';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    meadow = (await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE c.terrain = 'meadow' AND t.is_starter_zone ORDER BY abs(c.q) + abs(c.r) LIMIT 1`)).rows[0];
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  /** Сервисы и планировщик; combatRng — свой бросок для боя и поиска зверя (по умолчанию случайный). */
  function setup(combatRng = null) {
    const movement = createMovementService({ database, clock });
    activity = createActivityService({ database, clock, rngFor: () => ({ next: () => 0 }) });
    const combat = createCombatService({ database, clock, rng: combatRng });
    afk = createAfkService({ database, clock, movement, activity, combat });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: {
        ...BACKGROUND_NOOP, // сводки, вдохновение, сезоны — в своих тестах
        [movement.STEP_EVENT]: movement.handleStepEvent,
        [activity.ACTIVITY_EVENT]: activity.handleActivityEvent,
        [combat.TURN_EVENT]: combat.handleTurnEvent,
        [combat.REVIVE_EVENT]: combat.handleReviveEvent,
        [combat.SEARCH_EVENT]: combat.handleSearchEvent,
        [afk.THINK_EVENT]: afk.handleThinkEvent
      }
    });
  }

  beforeEach(() => {
    clock = createFakeClock('2026-12-08T12:00:00Z');
    setup();
  });

  let nextUser = 7000;
  async function slimeAt(cell, mastered = []) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    // Игрок не новичок: путь пройден, подсказок пути нет (сам путь — tutorial.test.js).
    await database.transaction((db) => require('../../src/services/tutorialService').skip(db, nextUser));
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cell.q, cell.r]);
    for (const skill of mastered) {
      await items.saveSkill(database, slime.id, skill, { practice: 5, manual_successes: 5, mastered_at: clock.now() }, clock.now());
    }
    return players.getSlime(database, slime.id);
  }

  /** Прокрутить мир: шаги времени + обработка всех созревших событий. */
  async function run(minutes, stepMinutes = 1) {
    for (let t = 0; t < minutes; t += stepMinutes) {
      clock.advance(stepMinutes * MIN);
      while (await scheduler.runOnce()) { /* пока есть созревшие события */ }
    }
  }

  test('без сценариев АФК не включается; неосвоенный сценарий не включить', async () => {
    const slime = await slimeAt(meadow);
    await expect(afk.setAfk(slime.id, true)).rejects.toMatchObject({ code: 'no_scenarios' });
    const id = await afk.addPreset(slime.id, 'forage_eat', 'Собирать и есть');
    await expect(afk.toggleScenario(slime.id, id)).rejects.toMatchObject({ code: 'not_mastered' });
  });

  test('«Собирать и есть» в АФК: слайм сам собирает ягоды, без сообщений о каждом сборе, освоение не растёт', async () => {
    const slime = await slimeAt(meadow, ['foraging']);
    const id = await afk.addPreset(slime.id, 'forage_eat', 'Собирать и есть');
    await afk.toggleScenario(slime.id, id);
    await afk.setAfk(slime.id, true);

    await run(60);
    const counts = await items.countByType(database, slime.id);
    expect(counts.berries).toBeGreaterThanOrEqual(5);
    const skill = await items.getSkill(database, slime.id, 'foraging');
    expect(skill.practice).toBeGreaterThan(5);
    expect(skill.manual_successes).toBe(5); // в АФК не считается
    const { rows } = await database.query(
      `SELECT count(*)::int AS n FROM outbox o JOIN houses h ON h.user_id = o.chat_id
        WHERE h.id = $1 AND o.payload->>'key' = 'gather.success'`, [slime.house_id]
    );
    expect(rows[0].n).toBe(0);
  });

  test('усталость на пороге — спит сам, потом продолжает', async () => {
    const slime = await slimeAt(meadow, ['foraging']);
    const id = await afk.addPreset(slime.id, 'forage_eat', 'Собирать и есть');
    await afk.toggleScenario(slime.id, id);
    await players.updateSlimeNeeds(database, slime.id, { fatigue: AFK.sleepAtFatigue });
    await afk.setAfk(slime.id, true);
    await run(1);
    expect((await players.getSlime(database, slime.id)).activity?.type).toBe('sleep');
    await run(6 * 60, 10);
    const after = await players.getSlime(database, slime.id);
    expect(Number(after.fatigue)).toBeLessThan(AFK.sleepAtFatigue);
  });

  test('полный инвентарь: «сценарий остановлен» приходит один раз, а не на каждой перепроверке (баг 2026-12-08)', async () => {
    await database.query('DELETE FROM raid_damage; DELETE FROM raid_bosses; DELETE FROM territory_reserves'); // ягоды не истощены
    const slime = await slimeAt(meadow, ['foraging']);
    const id = await afk.addPreset(slime.id, 'forage_eat', 'Собирать и есть');
    await afk.toggleScenario(slime.id, id);
    // Все ячейки сумки заняты разными вещами — ягодам места нет.
    const fillers = ['stone', 'clay', 'reed', 'flax', 'herbs', 'chitin', 'hide', 'meat', 'fish', 'wood', 'seaweed', 'copper_ore'];
    for (const typeKey of fillers) await items.addToInventory(database, slime.id, { typeKey, quantity: 1 });
    await afk.setAfk(slime.id, true);

    const notes = async () => (await database.query(
      `SELECT o.payload->>'key' AS key FROM outbox o JOIN houses h ON h.user_id = o.chat_id
        WHERE h.id = $1 AND o.payload->>'key' LIKE 'afk.%'`, [slime.house_id]
    )).rows.map((r) => r.key);
    await run(2 * 60, 5); // восемь перепроверок по 15 минут
    expect(await notes()).toEqual(['afk.fail_inventory_full']);

    // Освободил место — слайм снова собирает (память о заметке не мешает работе).
    await database.query("DELETE FROM items WHERE container_type = 'slime' AND container_id = $1 AND type_key = 'stone'", [slime.id]);
    await run(3 * 60, 5); // пока ждал, гулял по характеру (GDD §3.5.7) — сначала вернётся
    expect((await items.countByType(database, slime.id)).berries).toBeGreaterThan(0);
  });

  test('«здоровье на исходе» — с мини-сводкой: сколько убил и что добыл с прошлой остановки', async () => {
    const slime = await slimeAt(meadow, ['foraging']);
    const id = await afk.addPreset(slime.id, 'forage_eat', 'Собирать и есть');
    await afk.toggleScenario(slime.id, id);
    const j = (type, params) => database.query(
      'INSERT INTO journal_entries (house_id, slime_id, type, params) VALUES ($1, $2, $3, $4)', [slime.house_id, slime.id, type, params]
    );
    // Сделанное вручную до включения АФК в мини-сводку не попадает.
    await j('fight.win', { monster: 'steppe_wolf', loot: [{ typeKey: 'wood', quantity: 50 }] });
    await j('gather.success', { resource: 'clay', quantity: 6 });
    await afk.setAfk(slime.id, true);
    await j('fight.win', { monster: 'biter_hare', loot: [{ typeKey: 'meat', quantity: 1 }, { typeKey: 'hide', quantity: 1 }] });
    await j('fight.win', { monster: 'biter_hare', loot: [{ typeKey: 'meat', quantity: 1 }] });
    await j('gather.success', { resource: 'berries', quantity: 3 });
    const lowHp = () => database.query(
      'UPDATE slimes SET hp = 1, hp_at = $2, activity = NULL, afk_state = $3 WHERE id = $1',
      [slime.id, clock.now(), JSON.stringify({ scenario_id: id, step: 0, started: 0 })]
    );
    const last = async () => (await database.query(
      'SELECT o.payload FROM outbox o JOIN houses h ON h.user_id = o.chat_id WHERE h.id = $1 ORDER BY o.id DESC LIMIT 1', [slime.house_id]
    )).rows[0].payload;
    await database.query('DELETE FROM outbox');
    await lowHp();
    await afk.think(slime.id);
    const p1 = await last();
    expect(p1).toMatchObject({ key: 'afk.stopped_hp_summary', params: { kills: 2 } });
    const text = renderMessage(p1, 'ru');
    expect(text).toContain('убито 2');
    expect(text).toContain('Жёсткое мясо ×2');
    expect(text).toContain('Ягоды ×3');
    expect(text).not.toContain('Древесина');
    expect(text).not.toContain('Глина');
    // Следующая остановка без новых дел — без сводки.
    await lowHp();
    await afk.think(slime.id);
    expect((await last()).key).toBe('afk.stopped_hp');
  });

  test('стройка в АФК: собрать травы → (сам идёт) к шалашу → сдать → строить — шалаш готов', async () => {
    const land = require('../../src/repositories/land');
    const landService = require('../../src/services/landService');
    const hexSim = require('../../src/sim/hex');
    const terrainAt = await world.loadTerrainMap(database);
    // Стройка шалаша на соседнем лугу стартовой зоны.
    const next = hexSim.DIRECTION_KEYS.map((d) => hexSim.neighbor(meadow.q, meadow.r, d)).find((c) => terrainAt(c.q, c.r) === 'meadow');
    const slime = await slimeAt(meadow, ['foraging', 'construction']);
    const builder = await players.getSlime(database, slime.id);
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, next.q, next.r]);
    const site = await database.transaction(async (db) => landService.startSite(db, await players.getSlime(db, slime.id), 'hut'));
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, builder.q, builder.r]);
    await database.query('DELETE FROM raid_damage; DELETE FROM raid_bosses; DELETE FROM territory_reserves');

    // Как в мастере: «Собирать травы до 30» + «стройка → сдать и строить» (шаг «идти» — сам).
    const id = await afk.addPreset(slime.id, null, 'Шалаш');
    await afk.addStep(slime.id, id, { type: 'gather', resource: 'herbs', until: { kind: 'count', n: 30 } });
    await afk.addStep(slime.id, id, [{ type: 'go', target: { kind: 'building', id: Number(site.id) } }, { type: 'deliver' }, { type: 'build' }]);
    await afk.toggleScenario(slime.id, id);
    await afk.setAfk(slime.id, true);
    for (let h = 0; h < 48 && (await land.getBuilding(database, site.id)).status === 'site'; h++) await run(60, 5);
    expect((await land.getBuilding(database, site.id)).status).toBe('active');
    await afk.setAfk(slime.id, false);
    // Шаги стройки в АФК — молча, как сбор (баг 2026-12-15).
    const { rows } = await database.query("SELECT payload->>'key' AS key FROM outbox o JOIN houses h ON h.user_id = o.chat_id WHERE h.id = $1", [slime.house_id]);
    expect(rows.map((r) => r.key)).not.toContain('build.progress');
  });

  test('две чередующиеся причины — по одной заметке на каждую, словами, а не кодом (баг 2026-12-15)', async () => {
    await database.query('DELETE FROM raid_damage; DELETE FROM raid_bosses; DELETE FROM territory_reserves');
    const { renderMessage } = require('../../src/worker/sender');
    const slime = await slimeAt(meadow, ['foraging']);
    const id = await afk.addPreset(slime.id, 'forage_eat', 'Собирать и есть');
    await afk.toggleScenario(slime.id, id);
    let n = 0;
    const spy = jest.spyOn(activity, 'startGather').mockImplementation(async () => {
      throw Object.assign(new Error('x'), { code: n++ % 2 ? 'builder_skill' : 'some_new_code' });
    });
    await afk.setAfk(slime.id, true);
    await run(4 * 60, 5);
    await afk.setAfk(slime.id, false);
    spy.mockRestore();
    expect(n).toBeGreaterThan(3); // между попытками гуляет по характеру (GDD §3.5.7)
    const { rows } = await database.query(
      "SELECT o.payload FROM outbox o JOIN houses h ON h.user_id = o.chat_id WHERE h.id = $1 AND o.payload->>'key' = 'afk.fail_start' ORDER BY o.id", [slime.house_id]
    );
    const texts = rows.map((r) => renderMessage(r.payload, 'ru'));
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain('(что-то помешало)');
    expect(texts[1]).toContain('(мало практики «Строительства» для этой постройки)');
  });

  test('«запас истощён» в сценарии, который ходит туда-обратно, — одно сообщение, не на каждом круге (баг 2026-12-08)', async () => {
    const land = require('../../src/repositories/land');
    const reserves = require('../../src/repositories/reserves');
    const hexSim = require('../../src/sim/hex');
    const terrainAt = await world.loadTerrainMap(database);
    const near = hexSim.DIRECTION_KEYS.map((d) => hexSim.neighbor(meadow.q, meadow.r, d)).find((c) => terrainAt(c.q, c.r) === 'meadow');
    const cellA = await world.getCellInfo(database, near.q, near.r);
    const slime = await slimeAt(meadow, ['foraging']);
    // Точки сценария: A — соседняя клетка, B — клетка слайма (там ягоды истощены).
    await database.query("UPDATE buildings SET status = 'ruined' WHERE (q = $1 AND r = $2) OR (q = $3 AND r = $4)", [near.q, near.r, meadow.q, meadow.r]);
    const a = await land.createBuilding(database, { territoryId: cellA.territory_id, q: near.q, r: near.r, kind: 'hut', houseId: slime.house_id });
    const cellB = await world.getCellInfo(database, meadow.q, meadow.r);
    const b = await land.createBuilding(database, { territoryId: cellB.territory_id, q: meadow.q, r: meadow.r, kind: 'hut', houseId: slime.house_id });
    await reserves.lockReserve(database, cellB.territory_id, 'berries');
    await database.query("UPDATE territory_reserves SET amount = 0 WHERE territory_id = $1 AND resource = 'berries'", [cellB.territory_id]);
    const id = await afk.addPreset(slime.id, null, 'Круги');
    await afk.addStep(slime.id, id, [
      { type: 'go', target: { kind: 'building', id: Number(a.id) } },
      { type: 'go', target: { kind: 'building', id: Number(b.id) } },
      { type: 'gather', resource: 'berries', until: { kind: 'count', n: 20 } }
    ]);
    await afk.toggleScenario(slime.id, id);
    await database.query('DELETE FROM outbox');
    await afk.setAfk(slime.id, true);
    const notes = async () => (await database.query(
      "SELECT o.payload->>'key' AS key FROM outbox o JOIN houses h ON h.user_id = o.chat_id WHERE h.id = $1 AND o.payload->>'key' = 'afk.fail_depleted'",
      [slime.house_id]
    )).rows.length;
    await run(3 * 60, 5); // несколько кругов «A → B → истощено»
    const arrivals = (await database.query("SELECT count(*)::int AS n FROM journal_entries WHERE slime_id = $1 AND type = 'move.arrived'", [slime.id])).rows[0].n;
    expect(arrivals).toBeGreaterThanOrEqual(4); // действительно ходил кругами
    expect(await notes()).toBe(1);
    clock.advance((AFK.noteRepeatHours + 1) * 60 * MIN); // через 6 часов можно напомнить
    await run(60, 5);
    expect(await notes()).toBe(2);
    await afk.setAfk(slime.id, false);
    await database.query("DELETE FROM territory_reserves WHERE territory_id = $1 AND resource = 'berries'", [cellB.territory_id]);
    await database.query('DELETE FROM buildings WHERE id IN ($1, $2)', [a.id, b.id]);
  });

  test('последнее не делят (GDD §3.6.1): остался 1, его добывает слайм рода — АФК не берётся, заметка claimed; освободилось — берётся', async () => {
    const reserves = require('../../src/repositories/reserves');
    const slime = await slimeAt(meadow, ['foraging']);
    await database.query('UPDATE slimes SET food_slots = $2, fatigue = 0 WHERE id = $1', [slime.id,
      JSON.stringify(['fried_fish', 'flatbread', 'fried_meat'].map((food) => ({ food, quality: 3, eaten_at: clock.now().toISOString() })))]);
    const cell = await world.getCellInfo(database, meadow.q, meadow.r);
    const other = await players.createSlime(database, { houseId: slime.house_id, name: 'Второй', q: meadow.q, r: meadow.r });
    await database.query(`UPDATE slimes SET activity = '{"type":"gather","resource":"berries","minutes":5}' WHERE id = $1`, [other.id]);
    await reserves.lockReserve(database, cell.territory_id, 'berries');
    await database.query("UPDATE territory_reserves SET amount = 1, depleted_at = NULL WHERE territory_id = $1 AND resource = 'berries'", [cell.territory_id]);
    const id = await afk.addPreset(slime.id, 'forage_eat', 'Ягоды');
    await afk.toggleScenario(slime.id, id);
    await database.query('DELETE FROM outbox');
    await afk.setAfk(slime.id, true);
    await run(5);
    expect((await players.getSlime(database, slime.id)).activity?.type).not.toBe('gather');
    const { rows } = await database.query("SELECT o.payload->>'key' AS key FROM outbox o JOIN houses h ON h.user_id = o.chat_id WHERE h.id = $1", [slime.house_id]);
    expect(rows.map((r) => r.key)).toContain('afk.fail_claimed');
    // Второй закончил — последнее снова ничьё, сценарий берётся за ягоды.
    await database.query('UPDATE slimes SET activity = NULL WHERE id = $1', [other.id]);
    let act = null;
    for (let i = 0; i < 60 && act?.type !== 'gather'; i++) {
      await run(2);
      act = (await players.getSlime(database, slime.id)).activity;
    }
    expect(act).toMatchObject({ type: 'gather', resource: 'berries' });
    await afk.setAfk(slime.id, false);
    await database.query("DELETE FROM territory_reserves WHERE territory_id = $1 AND resource = 'berries'", [cell.territory_id]);
  });

  describe('простой в АФК (GDD §3.5.7, решение владельца 2026-12-26)', () => {
    const get = (id) => players.getSlime(database, id);

    /** Слайм в АФК со сценарием «ягоды», которых здесь сейчас не добыть (blocked = true). */
    async function stuck(temperament = 'tourist') {
      const slime = await slimeAt(meadow, ['foraging']);
      await database.query('UPDATE slimes SET temperament = $2, food_slots = $3, fatigue = 0 WHERE id = $1', [slime.id, temperament,
        JSON.stringify(['fried_fish', 'flatbread', 'fried_meat'].map((food) => ({ food, quality: 3, eaten_at: clock.now().toISOString() })))]);
      const id = await afk.addPreset(slime.id, 'forage_eat', 'Ягоды');
      await afk.toggleScenario(slime.id, id);
      return slime;
    }

    const worldService = require('../../src/services/worldService');
    let blocked;
    beforeEach(() => {
      blocked = true;
      const real = worldService.gatherBlocker;
      jest.spyOn(worldService, 'gatherBlocker').mockImplementation((db, cell, res, now, opts) => (blocked ? 'depleted' : real(db, cell, res, now, opts)));
    });
    afterEach(() => jest.restoreAllMocks());

    test('ресурс кончился — 15 мин стоит, потом самоиграйка; АФК включён; заметка одна', async () => {
      const slime = await stuck();
      await afk.setAfk(slime.id, true);
      await run(10);
      expect(await get(slime.id)).toMatchObject({ afk: true, autoplay_since: null, activity: null });
      await run(10);
      const s = await get(slime.id);
      expect(s.afk).toBe(true);
      expect(s.autoplay_since).toBeTruthy();
      expect(s.activity?.type).toBe('move'); // Турист пошёл гулять
      await run(120);
      const { rows } = await database.query("SELECT o.payload->>'key' AS key FROM outbox o JOIN houses h ON h.user_id = o.chat_id WHERE h.id = $1", [slime.house_id]);
      expect(rows.filter((r) => String(r.key).startsWith('afk.fail'))).toEqual([{ key: 'afk.fail_depleted' }]);
      expect((await get(slime.id)).autoplay_since).toBeTruthy();
    });

    test('ресурс вернулся — слайм возвращается на место и продолжает сценарий, самоиграйка кончилась', async () => {
      const slime = await stuck();
      await afk.setAfk(slime.id, true);
      await run(20);
      for (let i = 0; i < 40; i++) { // отошёл от места
        const s = await get(slime.id);
        if (s.q !== meadow.q || s.r !== meadow.r) break;
        await run(5);
      }
      const away = await get(slime.id);
      expect([away.q, away.r]).not.toEqual([meadow.q, meadow.r]);
      blocked = false;
      let s;
      for (let i = 0; i < 60; i++) {
        await run(2);
        s = await get(slime.id);
        if (s.activity?.type === 'gather') break;
      }
      expect(s).toMatchObject({ afk: true, autoplay_since: null, q: meadow.q, r: meadow.r });
      expect(s.activity).toMatchObject({ type: 'gather', resource: 'berries' });
      expect(s.afk_state.idle_since).toBeUndefined();
    });

    test('сумка занята больше половины — по характеру не собирает (Хомяк гуляет): место сценариям', async () => {
      const slime = await stuck('hamster');
      await database.query("INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ('wood', 11, 3, 'slime', $1)", [slime.id]);
      blocked = false;
      await database.query("UPDATE slimes SET behavior = jsonb_set(behavior, '{scenarios,0,steps,0,resource}', '\"mushrooms\"') WHERE id = $1", [slime.id]); // здесь не растут
      await afk.setAfk(slime.id, true);
      await run(180);
      expect((await get(slime.id)).autoplay_since).toBeTruthy();
      const { rows } = await database.query("SELECT 1 FROM journal_entries WHERE slime_id = $1 AND type LIKE 'gather.%'", [slime.id]);
      expect(rows).toHaveLength(0);
    });

    test('Турист в простое сувениры в сумку не кладёт: место сценариям', async () => {
      const slime = await stuck('tourist');
      await afk.setAfk(slime.id, true);
      await run(8 * 60);
      const { rows } = await database.query("SELECT type FROM journal_entries WHERE slime_id = $1 AND type IN ('autoplay.wander', 'autoplay.souvenir')", [slime.id]);
      expect(rows.length).toBeGreaterThan(3);
      expect(rows.some((r) => r.type === 'autoplay.souvenir')).toBe(false);
    });

    test('выключил АФК — самоиграйка простоя кончилась вместе с ним', async () => {
      const slime = await stuck();
      await afk.setAfk(slime.id, true);
      await run(20);
      expect((await get(slime.id)).autoplay_since).toBeTruthy();
      await afk.setAfk(slime.id, false);
      expect(await get(slime.id)).toMatchObject({ afk: false, autoplay_since: null, autoplay_state: null });
    });
  });

  test('сценарий не может продолжаться — сообщение с причиной', async () => {
    const slime = await slimeAt(meadow, ['foraging']);
    await afk.addPreset(slime.id, 'forage_eat', 'Грибы');
    // Заменяем ресурс на грибы — их на лугу нет.
    const s = await players.getSlime(database, slime.id);
    s.behavior.scenarios[0].steps[0].resource = 'mushrooms';
    s.behavior.scenarios[0].enabled = true;
    await players.setBehavior(database, slime.id, s.behavior);
    await afk.setAfk(slime.id, true);
    await run(2);
    const { rows } = await database.query(
      `SELECT o.payload->>'key' AS key FROM outbox o JOIN houses h ON h.user_id = o.chat_id WHERE h.id = $1`, [slime.house_id]
    );
    expect(rows.map((r) => r.key)).toContain('afk.fail_not_here');
  });

  test('охота в АФК идёт по раундам — раунд в игровую минуту, не мгновенно', async () => {
    const slime = await slimeAt(meadow, ['hunting', 'cooking']); // заготовка: охота + жарка
    const id = await afk.addPreset(slime.id, 'hunt_cook', 'Охота');
    await afk.toggleScenario(slime.id, id);
    await afk.setAfk(slime.id, true);
    await run(1);
    // Дичь есть — бой сразу, без поиска (GDD §3.6.1).
    const fighting = await players.getSlime(database, slime.id);
    expect(fighting.activity?.type).toBe('fight');
    expect(fighting.activity.afk).toBe(true);
    const round1 = fighting.activity.round;
    // Через пол игровой минуты раунд ещё не сыгран (с учётом SIM_TIME_SCALE из .env).
    clock.advance(minutesToMs(AFK.roundMinutes) / 2);
    await scheduler.runOnce();
    expect((await players.getSlime(database, slime.id)).activity?.round).toBe(round1);
    await run(60);
    const { rows } = await database.query("SELECT count(*)::int AS n FROM journal_entries WHERE slime_id = $1 AND type IN ('fight.win', 'death')", [slime.id]);
    expect(rows[0].n).toBeGreaterThanOrEqual(1);
  });

  test('охота в АФК при дефиците дичи: не нашёл — ищет снова, без сообщений и без счёта «побед»; дичь выбита — одна заметка за круги', async () => {
    setup({ next: () => 0 }); // rng = 0: при дефиците зверя не находят, босса нет
    const reserves = require('../../src/repositories/reserves');
    // Слаймы прошлых тестов ещё охотятся тут же в АФК — их победы съели бы последнюю дичь.
    await database.query('UPDATE slimes SET afk = false, activity = NULL, activity_event_id = NULL');
    const slime = await slimeAt(meadow, ['hunting', 'cooking']);
    const cell = await world.getCellInfo(database, meadow.q, meadow.r);
    await reserves.lockReserve(database, cell.territory_id, 'game');
    await database.query("UPDATE territory_reserves SET amount = 1, max = 100 WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
    const id = await afk.addPreset(slime.id, 'hunt_cook', 'Охота');
    await afk.toggleScenario(slime.id, id);
    await database.query('DELETE FROM outbox');
    await afk.setAfk(slime.id, true);
    await run(120);
    const { rows: [m] } = await database.query("SELECT count(*)::int AS n FROM journal_entries WHERE slime_id = $1 AND type = 'hunt.miss'", [slime.id]);
    expect(m.n).toBeGreaterThanOrEqual(10); // ~5 мин на поиск — искал снова и снова
    const st = await players.getSlime(database, slime.id);
    expect(st.afk_state).toMatchObject({ step: 0 }); // промахи не засчитаны как победы — шаг охоты не кончился
    expect(st.afk_state.started).toBeLessThanOrEqual(1);
    const keys = async () => (await database.query(`SELECT o.payload->>'key' AS k FROM outbox o JOIN houses h ON h.user_id = o.chat_id
      JOIN slimes s ON s.house_id = h.id WHERE s.id = $1`, [slime.id])).rows.map((r) => r.k);
    expect((await keys()).filter((k) => k.startsWith('hunt.') || k.startsWith('afk.fail'))).toEqual([]);

    // Дичь выбита: охота встаёт с одной заметкой, сколько бы кругов ни прошло (перепроверка — 15 мин).
    await database.query("UPDATE territory_reserves SET amount = 0 WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
    await run(180, 5);
    expect((await keys()).filter((k) => k === 'afk.fail_game_depleted')).toHaveLength(1);
    await afk.setAfk(slime.id, false);
    await database.query("DELETE FROM territory_reserves WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
  });

  test('самоиграйка (GDD §3.5.7): час простоя — Обжора добывает и ест, сытый бродит раз в 30 мин; ни одного сообщения за круги; ручное действие выключает', async () => {
    await database.query('UPDATE slimes SET afk = false, activity = NULL, activity_event_id = NULL, autoplay_since = NULL');
    const slime = await slimeAt(meadow);
    await database.query("UPDATE slimes SET temperament = 'glutton', last_busy_at = $2, food_slots = $3 WHERE id = $1", [slime.id, new Date(clock.now().getTime() - 30 * MIN), '[]']);
    expect(await afk.autoplayTick(clock.now())).toBe(0); // простой 30 мин — рано
    await database.query('UPDATE slimes SET last_busy_at = $2 WHERE id = $1', [slime.id, new Date(clock.now().getTime() - 61 * MIN)]);
    await database.query('DELETE FROM outbox');
    expect(await afk.autoplayTick(clock.now())).toBe(1);
    expect((await players.getSlime(database, slime.id)).autoplay_since).not.toBeNull();
    expect(await afk.autoplayTick(clock.now())).toBe(0); // уже идёт — второй раз не начинает

    // Голодный Обжора на лугу: собирает ягоды и ест. Освоение от самоиграйки не растёт.
    await run(90);
    const { rows: ate } = await database.query(
      "SELECT type FROM journal_entries WHERE slime_id = $1 AND type IN ('gather.success', 'food.poisoned') ORDER BY id", [slime.id]);
    expect(ate.map((r) => r.type)).toEqual(expect.arrayContaining(['gather.success', 'food.poisoned'])); // ⚪ ягоды при rng 0 — отравление, но ел
    const foraging = await items.getSkill(database, slime.id, 'foraging');
    expect(foraging.practice).toBeGreaterThan(0);
    expect(foraging.manual_successes).toBe(0);

    // Сытый: бродит раз в 30 мин — за 59 мин (пока еда действует) 2 шага: сразу и через 30 мин.
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL, fatigue = 0, food_slots = $2 WHERE id = $1', [slime.id,
      JSON.stringify(['berries', 'fried_fish', 'flatbread'].map((food) => ({ food, quality: 3, eaten_at: clock.now().toISOString() })))]);
    await database.query("DELETE FROM journal_entries WHERE slime_id = $1 AND type = 'autoplay.wander'", [slime.id]);
    await afk.autoplayThink(await players.getSlime(database, slime.id), clock.now());
    await run(59);
    const { rows: [w] } = await database.query("SELECT count(*)::int AS n FROM journal_entries WHERE slime_id = $1 AND type = 'autoplay.wander'", [slime.id]);
    expect(w.n).toBe(2);
    const hex = require('../../src/sim/hex');
    const now = await players.getSlime(database, slime.id);
    expect(hex.distance(now, now.autoplay_state.origin)).toBeLessThanOrEqual(5);

    // За все круги — ни одного сообщения этому игроку (сбор, еда, приход — молча).
    const { rows: msgs } = await database.query(`SELECT o.payload->>'key' AS k FROM outbox o JOIN houses h ON h.user_id = o.chat_id
      JOIN slimes s ON s.house_id = h.id WHERE s.id = $1`, [slime.id]);
    expect(msgs.map((m) => m.k)).toEqual([]);
    const { rows: [on] } = await database.query("SELECT count(*)::int AS n FROM journal_entries WHERE slime_id = $1 AND type = 'autoplay.on'", [slime.id]);
    expect(on.n).toBe(1);

    // Ручное действие — самоиграйка выкл., простой заново.
    await players.touchBusy(database, slime.id);
    const off = await players.getSlime(database, slime.id);
    expect(off.autoplay_since).toBeNull();
    expect(await afk.think(slime.id)).toBe('off'); // без АФК и самоиграйки — не думает
  });

  test('проверка самоиграйки — одна на мир: две цепочки сливаются в одну', async () => {
    const events = require('../../src/repositories/events');
    await database.query("DELETE FROM scheduled_events WHERE type = 'slime.autoplay_tick'");
    const id1 = await events.scheduleEvent(database, { type: afk.AUTOPLAY_TICK, dueAt: clock.now(), payload: {} });
    const id2 = await events.scheduleEvent(database, { type: afk.AUTOPLAY_TICK, dueAt: clock.now(), payload: {} });
    await database.transaction((db) => afk.handleAutoplayTick(db, { id: id1 }));
    await database.query("UPDATE scheduled_events SET status = 'done' WHERE id = $1", [id1]);
    await database.transaction((db) => afk.handleAutoplayTick(db, { id: id2 }));
    await database.query("UPDATE scheduled_events SET status = 'done' WHERE id = $1", [id2]);
    const { rows } = await database.query("SELECT count(*)::int AS n FROM scheduled_events WHERE type = 'slime.autoplay_tick' AND status = 'pending'");
    expect(rows[0].n).toBe(1);
    await database.query("DELETE FROM scheduled_events WHERE type = 'slime.autoplay_tick'");
  });

  test('выключение АФК: слайм перестаёт брать новые дела', async () => {
    const slime = await slimeAt(meadow, ['foraging']);
    const id = await afk.addPreset(slime.id, 'forage_eat', 'Собирать и есть');
    await afk.toggleScenario(slime.id, id);
    await afk.setAfk(slime.id, true);
    await run(1);
    await afk.setAfk(slime.id, false);
    await run(30);
    const s = await players.getSlime(database, slime.id);
    expect(s.afk).toBe(false);
    expect(s.activity).toBeNull();
  });
});
