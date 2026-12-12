// Сайт (GDD §13.8): /api/me, /api/slime, вход виджетом, SSE по NOTIFY. Нужна DATABASE_URL_TEST.
const http = require('http');
const request = require('supertest');
const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { ensurePlayer } = require('../../src/services/playerService');
const events = require('../../src/repositories/events');
const world = require('../../src/repositories/world');
const { createApp } = require('../../src/services/webServer');
const { createHouseEvents } = require('../../src/web/houseEvents');
const { signWidgetData } = require('../../src/web/telegramAuth');
const session = require('../../src/web/session');
const { slimeView } = require('../../src/views/slimeView');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const USER = 7001;
const TOKEN = '123456:TEST-TOKEN';

describeDb('веб-клиент: API (PostgreSQL)', () => {
  let app;
  let houseEvents;
  let house;
  let slime;
  const cookie = () => `${session.COOKIE}=${session.issueToken(USER)}`;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.INSPIRATION_MODE = 'test';
    process.env.WEB_SESSION_SECRET = 'test-secret';
    process.env.BOT_TOKEN = TOKEN;
    process.env.BOT_USERNAME = 'test_bot';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, world_firsts, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    ({ house, slime } = await ensurePlayer(database, { userId: USER, firstName: 'Тест', language: 'en' }));
    houseEvents = createHouseEvents({ database });
    await houseEvents.start();
    app = createApp({ houseEvents, distDir: '/nonexistent', heartbeatMs: 100 });
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await houseEvents.stop();
    await database.close();
  });

  test('/health как был; гость: /api/me — 401, /api/config — имя бота', async () => {
    expect((await request(app).get('/health')).body).toEqual({ ok: true });
    expect((await request(app).get('/api/me')).status).toBe(401);
    expect((await request(app).get('/api/slime')).status).toBe(401);
    expect((await request(app).get('/api/config')).body.botUsername).toBe('test_bot');
  });

  test('с cookie: /api/me — игрок, род, слайм, язык', async () => {
    const res = await request(app).get('/api/me').set('Cookie', cookie());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ user: { id: USER, firstName: 'Тест' }, lang: 'en', house: { id: house.id }, slime: { id: slime.id, name: slime.name } });
  });

  test('вход виджетом: валидный — cookie и игрок; подделка — 401; новый игрок создаётся', async () => {
    const data = { id: USER, first_name: 'Тест', auth_date: Math.floor(Date.now() / 1000) };
    const ok = await request(app).post('/api/auth/telegram').send({ ...data, hash: signWidgetData(data, TOKEN) });
    expect(ok.status).toBe(200);
    expect(ok.headers['set-cookie'][0]).toMatch(new RegExp(`^${session.COOKIE}=.*HttpOnly`));
    expect(ok.body.lang).toBe('en'); // язык существующего игрока не перезаписан

    const bad = await request(app).post('/api/auth/telegram').send({ ...data, id: USER + 1, hash: signWidgetData(data, TOKEN) });
    expect(bad.status).toBe(401);
    expect(bad.body.error).toBe('bad_hash');

    const fresh = { id: USER + 2, first_name: 'Новый', auth_date: Math.floor(Date.now() / 1000) };
    const created = await request(app).post('/api/auth/telegram').set('Accept-Language', 'ru-RU,ru').send({ ...fresh, hash: signWidgetData(fresh, TOKEN) });
    expect(created.status).toBe(200);
    expect(created.body.slime).not.toBeNull();
    expect(created.body.lang).toBe('ru');

    const out = await request(app).post('/api/auth/logout');
    expect(out.headers['set-cookie'][0]).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  test('/api/slime — read-модель выбранного слайма; чужой id — свой слайм; локаль отдаётся', async () => {
    const res = await request(app).get('/api/slime').set('Cookie', cookie());
    expect(res.status).toBe(200);
    expect(res.body.slime).toMatchObject({ id: slime.id, name: slime.name, activity: null, status: { hpMax: expect.any(Number), foodMax: require('../../src/constants/needs').FOOD.slots } });
    expect(res.body.slimes).toHaveLength(1);
    const view = await slimeView(database, { user: { selected_slime_id: slime.id }, house }, 999999);
    expect(view.slime.id).toBe(slime.id);
    const loc = await request(app).get('/api/locale/ru');
    expect(loc.body.slime.idle).toBeDefined();
    expect((await request(app).get('/api/locale/xx')).status).toBe(404);
  });

  test('SSE: подписчик рода получает событие после addJournalEntry; чужой род — нет', async () => {
    const mine = [];
    const theirs = [];
    const off1 = houseEvents.subscribe(house.id, (e) => mine.push(e));
    const off2 = houseEvents.subscribe(house.id + 100, (e) => theirs.push(e));
    await events.addJournalEntry(database, { houseId: house.id, slimeId: slime.id, type: 'test_event', params: {} });
    await database.transaction((db) => events.enqueueMessage(db, { chatId: USER, payload: { key: 'x' } }));
    await new Promise((r) => setTimeout(r, 300));
    expect(mine).toEqual([{ houseId: house.id, type: 'test_event' }, { houseId: house.id, type: 'message' }]);
    expect(theirs).toEqual([]);
    off1(); off2();
    expect(houseEvents.subscriberCount(house.id)).toBe(0);
  });

  test('GET /api/events — поток: hello, событие, heartbeat; отключение снимает подписку', async () => {
    const server = app.listen(0);
    const { port } = server.address();
    const chunks = [];
    const req = http.get({ port, path: '/api/events', headers: { Cookie: cookie() } }, (res) => {
      expect(res.headers['content-type']).toBe('text/event-stream');
      res.on('data', (c) => chunks.push(String(c)));
    });
    await new Promise((r) => setTimeout(r, 150));
    await events.addJournalEntry(database, { houseId: house.id, type: 'sse_event' });
    await new Promise((r) => setTimeout(r, 300));
    const text = chunks.join('');
    expect(text).toContain(`event: hello\ndata: {"houseId":${house.id}}`);
    expect(text).toContain(`event: house\ndata: {"houseId":${house.id},"type":"sse_event"}`);
    expect(text).toContain(': ping');
    expect(houseEvents.subscriberCount(house.id)).toBe(1);
    req.destroy();
    await new Promise((r) => setTimeout(r, 100));
    expect(houseEvents.subscriberCount(house.id)).toBe(0);
    await new Promise((r) => server.close(r));
  });
});
