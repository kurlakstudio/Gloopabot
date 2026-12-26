// Интеграция: мир в PostgreSQL, планировщик и перемещение слайма (техдизайн слоя 1, §8).
// Нужна отдельная тестовая БД: DATABASE_URL_TEST (все таблицы в ней очищаются!).
// Без неё тесты пропускаются.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld, updateNames, updateTerrain } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createMovementService } = require('../../src/services/movementService');
const { createScheduler } = require('../../src/worker/scheduler');
const { createSender } = require('../../src/worker/sender');
const { ensurePlayer } = require('../../src/services/playerService');
const players = require('../../src/repositories/players');
const world = require('../../src/repositories/world');
const hex = require('../../src/sim/hex');

const { NEUTRAL_TIME } = require('../utils/world-time');
const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;

const HOUR = 60 * 60 * 1000;

describeDb('слой 1: перемещение через планировщик (PostgreSQL)', () => {
  let clock;
  let movement;
  let scheduler;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE outbox, journal_entries, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('UPDATE users SET selected_slime_id = NULL');
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
  });

  afterAll(async () => {
    await database.close();
  });

  beforeEach(() => {
    clock = createFakeClock(NEUTRAL_TIME); // без сезона и погоды (слой 6)
    movement = createMovementService({ database, clock });
    scheduler = createScheduler({
      database, clock, logger: { error: () => {} },
      handlers: { [movement.STEP_EVENT]: movement.handleStepEvent }
    });
  });

  async function newSlime(userId) {
    const { slime } = await ensurePlayer(database, { userId, firstName: 'T', language: 'ru' });
    return slime;
  }

  test('/start создаёт род и слайма в стартовой зоне; повторный — не дублирует', async () => {
    const slime = await newSlime(1001);
    const cell = await world.getCellInfo(database, slime.q, slime.r);
    expect(cell.is_starter_zone).toBe(true);
    const again = await ensurePlayer(database, { userId: 1001, language: 'ru' });
    expect(again.created).toBe(false);
    expect(again.slime.id).toBe(slime.id);
  });

  test('путь из нескольких шагов завершается по мере хода времени', async () => {
    const slime = await newSlime(1002);
    const terrainAt = await world.loadTerrainMap(database);
    // Цель — проходимая клетка в нескольких шагах.
    const target = [hex.neighbor(slime.q, slime.r, 'e'), { q: slime.q + 3, r: slime.r }]
      .reverse().find((c) => terrainAt(c.q, c.r) && terrainAt(c.q, c.r) !== 'river');
    await movement.startMove(slime.id, target);
    // Начало шага (step_at) — для анимации хода на сайте; next_at — приход в следующую клетку.
    const started = (await players.getSlime(database, slime.id)).activity;
    expect(started.step_at).toBe(clock.now().toISOString());
    expect(Date.parse(started.next_at)).toBeGreaterThan(Date.parse(started.step_at));

    expect(await scheduler.runOnce()).toBe(0); // время ещё не пришло
    for (let i = 0; i < 10; i++) {
      clock.advance(HOUR);
      await scheduler.runOnce();
    }
    const after = await players.getSlime(database, slime.id);
    expect({ q: after.q, r: after.r }).toEqual({ q: target.q, r: target.r });
    expect(after.activity).toBeNull();

    const { rows } = await database.query(
      "SELECT payload FROM outbox WHERE chat_id = 1002 AND payload->>'key' = 'move.arrived'"
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].payload.mapOf).toBe(slime.id);
    expect(rows[0].payload.joke).toMatchObject({ key: 'move.arrived_jokes' });

    // Отправитель шлёт «дошёл» картинкой окрестности с текстом в подписи; без картинки — текстом.
    const sent = [];
    const api = {
      sendMessage: async (chatId, text) => { sent.push({ kind: 'text', chatId, text }); },
      sendPhoto: async (chatId, media, extra) => { sent.push({ kind: 'photo', chatId, media, caption: extra.caption }); return { photo: [{ file_id: 'f1' }] }; }
    };
    const remembered = [];
    const mapPhoto = {
      get: async (db, s) => ({ media: `map-of-${s.id}`, signature: 'sig', cached: false }),
      remember: (sig, msg) => remembered.push([sig, msg.photo[0].file_id])
    };
    await createSender({ database, api, mapPhoto, logger: { error: () => {} } }).runOnce();
    const arrived = sent.find((m) => Number(m.chatId) === 1002 && (m.kind === 'text' ? m.text : m.caption).includes('дошёл'));
    expect(arrived).toMatchObject({ kind: 'photo', media: `map-of-${slime.id}` });
    expect(arrived.caption).toContain('дошёл');
    expect(remembered).toEqual([['sig', 'f1']]);

    await database.query("UPDATE outbox SET status = 'pending', sent_at = NULL WHERE chat_id = 1002");
    sent.length = 0;
    await createSender({ database, api, mapPhoto: { get: async () => null }, logger: { error: () => {} } }).runOnce();
    expect(sent.find((m) => Number(m.chatId) === 1002 && (m.kind === 'text' ? m.text : m.caption).includes('дошёл'))).toMatchObject({ kind: 'text' });
  });

  test('«дошёл» выбранного слайма — сразу экран карты со стрелками; невыбранного — прежнее сообщение', async () => {
    const slime = await newSlime(1003);
    const players2 = require('../../src/repositories/players');
    const target = hex.neighbor(slime.q, slime.r, 'e');
    await database.query('DELETE FROM outbox');
    await movement.startMove(slime.id, target);
    for (let i = 0; i < 3; i++) { clock.advance(HOUR); await scheduler.runOnce(); }
    const sent = [];
    const api = {
      sendMessage: async (chatId, text, extra) => { sent.push({ kind: 'text', chatId, text, extra }); },
      sendPhoto: async (chatId, media, extra) => { sent.push({ kind: 'photo', chatId, caption: extra.caption, extra }); return { photo: [{ file_id: 'f2' }] }; }
    };
    const mapPhoto = { get: async () => ({ media: 'm', signature: 's' }), remember: () => {} };
    const data = (m) => m.extra.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
    // Выбранный (единственный) слайм: картинка, подпись — «дошёл» и экран карты, кнопки — стрелки.
    await createSender({ database, api, mapPhoto, logger: { error: () => {} } }).runOnce();
    const screen = sent.find((m) => Number(m.chatId) === 1003);
    expect(screen.kind).toBe('photo');
    expect(screen.caption).toContain('дошёл');
    expect(data(screen).some((d) => d.startsWith('s:mv:'))).toBe(true);
    // Выбран другой слайм — прежнее сообщение с кнопкой «Слайм».
    await database.query("UPDATE outbox SET status = 'pending', sent_at = NULL WHERE chat_id = 1003");
    await database.query('UPDATE users SET selected_slime_id = NULL WHERE user_id = 1003');
    sent.length = 0;
    await createSender({ database, api, mapPhoto, logger: { error: () => {} } }).runOnce();
    const plain = sent.find((m) => Number(m.chatId) === 1003);
    expect(plain.extra?.reply_markup).toBeUndefined(); // без кнопки «Открыть экран» — она больше не нужна
    expect((await players2.getSlime(database, slime.id)).activity).toBeNull();
  });

  test('повторное нажатие той же стрелки не сбрасывает таймер шага (баг 2026-12-07)', async () => {
    const slime = await newSlime(1005);
    const terrainAt = await world.loadTerrainMap(database);
    const dir = hex.DIRECTION_KEYS.find((d) => {
      const n = hex.neighbor(slime.q, slime.r, d);
      return terrainAt(n.q, n.r) && terrainAt(n.q, n.r) !== 'river';
    });
    await movement.startStep(slime.id, dir, slime);
    const first = await players.getSlime(database, slime.id);
    clock.advance(5 * 1000);
    await expect(movement.startStep(slime.id, dir, slime)).rejects.toMatchObject({ code: 'already_moving' });
    const second = await players.getSlime(database, slime.id);
    expect(second.activity_event_id).toBe(first.activity_event_id);
  });

  test('остановка отменяет событие: слайм не двигается', async () => {
    const slime = await newSlime(1003);
    const terrainAt = await world.loadTerrainMap(database);
    const dir = hex.DIRECTION_KEYS.find((d) => {
      const n = hex.neighbor(slime.q, slime.r, d);
      return terrainAt(n.q, n.r) && terrainAt(n.q, n.r) !== 'river';
    });
    await movement.startStep(slime.id, dir, slime);
    await movement.stop(slime.id);
    clock.advance(HOUR);
    await scheduler.runOnce();
    const after = await players.getSlime(database, slime.id);
    expect({ q: after.q, r: after.r }).toEqual({ q: slime.q, r: slime.r });
  });

  test('повтор устаревшего события не двигает слайма второй раз', async () => {
    const slime = await newSlime(1004);
    const terrainAt = await world.loadTerrainMap(database);
    const dir = hex.DIRECTION_KEYS.find((d) => {
      const n = hex.neighbor(slime.q, slime.r, d);
      return terrainAt(n.q, n.r) && terrainAt(n.q, n.r) !== 'river';
    });
    await movement.startStep(slime.id, dir, slime);
    const { activity_event_id: eventId } = await players.getSlime(database, slime.id);
    clock.advance(HOUR);
    await scheduler.runOnce();
    const moved = await players.getSlime(database, slime.id);

    // Подменяем статус события обратно на pending — как если бы его выдали повторно.
    await database.query("UPDATE scheduled_events SET status = 'pending' WHERE id = $1", [eventId]);
    await scheduler.runOnce();
    const again = await players.getSlime(database, slime.id);
    expect({ q: again.q, r: again.r }).toEqual({ q: moved.q, r: moved.r });
    const { rows } = await database.query('SELECT status FROM scheduled_events WHERE id = $1', [eventId]);
    expect(rows[0].status).toBe('cancelled');
  });

  test('ошибка обработчика не теряет событие: попытка записана, повтор позже', async () => {
    const failing = createScheduler({
      database, clock, logger: { error: () => {} },
      handlers: { boom: async () => { throw new Error('boom'); } }
    });
    const { rows: [ev] } = await database.query(
      "INSERT INTO scheduled_events (type, due_at) VALUES ('boom', $1) RETURNING id", [clock.now()]
    );
    await failing.runOnce();
    const { rows } = await database.query('SELECT status, attempts FROM scheduled_events WHERE id = $1', [ev.id]);
    expect(rows[0]).toEqual({ status: 'pending', attempts: 1 });
  });

  test('обновление названий работает на живом мире со слаймами', async () => {
    const w = generateMezhdurechye();
    await database.query("UPDATE territories SET name_ru = 'старое', name_en = 'old'");
    const n = await database.transaction((db) => updateNames(db, w));
    expect(n).toBe(w.regions.length + w.districts.length + w.territories.length);
    const { rows } = await database.query("SELECT name_ru FROM territories WHERE key = 't001'");
    expect(rows[0].name_ru).toBe(w.territories[0].name_ru);
  });

  test('обновление ландшафта на живом мире: меняет клетки, но не при другой раскладке', async () => {
    const w = generateMezhdurechye();
    await database.query("UPDATE cells SET terrain = 'marsh' WHERE q = 0 AND r = 0");
    const res = await database.transaction((db) => updateTerrain(db, w));
    expect(res.changed).toBe(1);
    const { rows } = await database.query('SELECT terrain FROM cells WHERE q = 0 AND r = 0');
    expect(rows[0].terrain).toBe(w.cells.find((c) => c.q === 0 && c.r === 0).terrain);

    const other = generateMezhdurechye(w.seed + 1);
    await expect(database.transaction((db) => updateTerrain(db, other))).rejects.toThrow('перегенерация');
  });

  test('перезапись мира со слаймами запрещена', async () => {
    await expect(database.transaction((db) => writeWorld(db, generateMezhdurechye())))
      .rejects.toThrow('перезапись запрещена');
  });
});
