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
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');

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
    expect(res.body.slimes[0]).toMatchObject({ id: slime.id, temperament: res.body.slime.temperament }); // портрет в полосе слаймов (этап E)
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

  // ── Этап 2: read-модели Дел и Вещей, действия ────────────────────────────────
  describe('read-модели и действия', () => {
    const post = (name, body = {}) => request(app).post(`/api/action/${name}`).set('Cookie', cookie()).send(body);
    const get = (path) => request(app).get(path).set('Cookie', cookie());

    beforeAll(async () => {
      const meadow = (await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
        WHERE c.terrain = 'meadow' AND t.is_starter_zone ORDER BY abs(c.q) + abs(c.r) LIMIT 1`)).rows[0];
      await database.query('UPDATE slimes SET q = $2, r = $3, fatigue = 0, activity = NULL, afk = false WHERE id = $1', [slime.id, meadow.q, meadow.r]);
      await database.query("UPDATE users SET tutorial = '{}'::jsonb, last_active_at = now() - interval '1 day' WHERE user_id = $1", [USER]);
      await items.addToInventory(database, slime.id, { typeKey: 'berries', quantity: 5, quality: 3 });
      await items.addToInventory(database, slime.id, { typeKey: 'wood', quantity: 6, quality: 3 });
      await items.addGear(database, slime.id, { typeKey: 'club', durability: 20, quality: 3 });
      analytics._set({ track: (id, e, p) => tracked.push([Number(id), e, p]), identify: () => {} });
    });
    const tracked = [];
    const analytics = require('../../src/services/analytics');
    afterAll(() => analytics._set(null));

    test('путь новичка на первом шаге: ремесло и снаряжение — too_early с номером шага; еда и сбор открыты', async () => {
      const craft = await post('craft', { recipe: 'club' });
      expect(craft.status).toBe(409);
      expect(craft.body).toMatchObject({ error: 'too_early', step: 'name', n: 1, total: 8 });
      expect((await post('equip', { itemId: 1 })).body.error).toBe('too_early');
      const itemsView = await get('/api/items');
      expect(itemsView.body.actions.map((a) => a.name)).toEqual(['eat']);
      // Дальше — путь пройден.
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [USER]);
    });

    test('/api/work: клетка, ресурсы луга, действия сбора и сна; /api/items: сумка, рецепты, действия', async () => {
      const work = await get('/api/work');
      expect(work.status).toBe(200);
      expect(work.body.cell.terrain).toBe('meadow');
      expect(work.body.resources.map((r) => r.resource)).toEqual(expect.arrayContaining(['berries']));
      expect(work.body.actions).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'gather', resource: 'berries' }), expect.objectContaining({ name: 'sleep', hasShelter: false })]));
      expect(work.body.shelter).toBeNull();

      const inv = await get('/api/items');
      expect(inv.status).toBe(200);
      expect(inv.body.load).toMatchObject({ slots: 3, over: false });
      const club = inv.body.inventory.find((i) => i.typeKey === 'club');
      expect(club).toMatchObject({ kind: 'gear', durability: 20, durMax: 60, repair: { material: 'wood', cost: 3 } });
      expect(inv.body.recipes.find((r) => r.key === 'club')).toMatchObject({ available: true, inputs: { wood: 4 } });
      expect(inv.body.recipes.find((r) => r.key === 'baked_mushrooms').missing).toEqual([{ typeKey: 'mushrooms', need: 2, have: 0 }]);
      const names = inv.body.actions.map((a) => a.name);
      expect(names).toEqual(expect.arrayContaining(['eat', 'equip', 'repair', 'craft']));
      expect((await get('/api/items/999999')).body.slime.id).toBe(slime.id); // чужой id — свой слайм
    });

    test('ошибки сервиса — 409 с кодом: сон бодрому — not_tired; неизвестное действие — 404; плохой параметр — 400', async () => {
      const sleep = await post('sleep');
      expect(sleep.status).toBe(409);
      expect(sleep.body).toEqual({ error: 'not_tired' });
      expect((await post('dance')).status).toBe(404);
      expect((await post('gather', { resource: 'DROP TABLE' })).status).toBe(400);
      expect((await post('gather', { resource: 'gold' })).body.error).toBe('not_here');
      expect((await request(app).post('/api/action/sleep')).status).toBe(401);
    });

    test('аналитика (GDD §12.2): каждое действие с сайта — web_action с кодом ошибки; первое за сутки — daily_active с platform=web, один раз', () => {
      const mine = tracked.filter(([id]) => id === USER);
      expect(mine).toEqual(expect.arrayContaining([
        [USER, 'web_action', { action: 'craft', ok: false, error: 'too_early' }],
        [USER, 'web_action', { action: 'sleep', ok: false, error: 'not_tired' }],
        [USER, 'web_action', { action: 'dance', ok: false, error: 'unknown_action' }]
      ]));
      expect(mine.filter(([, e]) => e === 'daily_active')).toEqual([[USER, 'daily_active', { platform: 'web' }]]);
    });

    test('надеть и снять — мгновенно; починка — занятие; еда — съедена и слот занят', async () => {
      const inv = (await get('/api/items')).body;
      const club = inv.inventory.find((i) => i.typeKey === 'club');
      const eq = await post('equip', { itemId: club.id });
      expect(eq.body).toEqual({ ok: true, result: { slot: 'weapon' } });
      expect((await items.listEquipped(database, slime.id)).map((i) => i.type_key)).toEqual(['club']);
      expect((await get('/api/work')).body.gear).toEqual([{ id: club.id, typeKey: 'club', slot: 'weapon', durability: 20, durMax: 60 }]);
      const uq = await post('unequip', { slot: 'weapon' });
      expect(uq.body.ok).toBe(true);
      expect(await items.listEquipped(database, slime.id)).toEqual([]);
      expect((await post('unequip', { slot: 'nowhere' })).body.error).toBe('gear_cannot');

      const berries = inv.inventory.find((i) => i.typeKey === 'berries');
      const eat = await post('eat', { itemId: berries.id });
      expect(eat.body).toEqual({ ok: true, result: { food: 'berries' } });
      const after = (await get('/api/slime')).body;
      expect(after.slime.status.food).toBe(1);
      expect((await post('eat', { itemId: berries.id })).body.error).toBe('same_food');

      const rp = await post('repair', { itemId: club.id });
      expect(rp.body.ok).toBe(true);
      expect((await players.getSlime(database, slime.id)).activity).toMatchObject({ type: 'repair', typeKey: 'club' });
      // Занят — других дел нет, только «Стоп»; ремесло в занятости — busy.
      expect((await get('/api/work')).body.actions).toEqual([{ name: 'stop' }]);
      expect((await post('craft', { recipe: 'club' })).body).toMatchObject({ error: 'busy', type: 'repair' });
      expect((await post('stop')).body).toEqual({ ok: true, result: { stopped: true } });
      expect((await players.getSlime(database, slime.id)).activity).toBeNull();
      expect((await post('stop')).body.result.stopped).toBe(false);
    });

    test('сбор с сайта выключает АФК (как ручное действие в боте) и обновляет last_active_at; ремесло — занятие', async () => {
      await database.query('UPDATE slimes SET afk = true WHERE id = $1', [slime.id]);
      // last_active_at пишется не чаще раза в минуту (GDD §13.4) — предыдущие действия его уже тронули.
      await database.query("UPDATE users SET last_active_at = now() - interval '1 day' WHERE user_id = $1", [USER]);
      const before = (await players.getUser(database, USER)).last_active_at;
      const g = await post('gather', { resource: 'berries' });
      expect(g.status).toBe(200);
      expect(g.body.result).toMatchObject({ minutes: expect.any(Number) });
      const s = await players.getSlime(database, slime.id);
      expect(s.afk).toBe(false);
      expect(s.activity.type).toBe('gather');
      expect(new Date((await players.getUser(database, USER)).last_active_at).getTime()).toBeGreaterThan(new Date(before).getTime());
      await post('stop');
      const c = await post('craft', { recipe: 'club' });
      expect(c.body.ok).toBe(true);
      expect((await players.getSlime(database, slime.id)).activity).toMatchObject({ type: 'craft', recipe: 'club' });
      expect((await get('/api/slime')).body.actions).toEqual([{ name: 'stop' }, { name: 'hold', on: true }]);
      await post('stop');
      // «⚓ Стоять здесь» и «Идти и спать» (GDD §3.5.8–3.5.9) с сайта; идти некуда — причина словами.
      expect((await post('hold', { on: true })).body.result).toMatchObject({ hold: true });
      expect((await get('/api/slime')).body.slime).toMatchObject({ hold: true, autoplay: false });
      expect((await post('hold', { on: false })).body.result).toMatchObject({ hold: false });
      expect((await post('bed', { where: 'home' })).body).toMatchObject({ key: 'move.error_no_bed' });
      expect((await post('bed', { where: 'moon' })).status).toBe(400);
    });

    test('локаль: сжата при gzip; с текущей версией — кэш на год, без неё — no-cache; версия в /api/config', async () => {
      const res = await request(app).get('/api/locale/ru').set('Accept-Encoding', 'gzip');
      expect(res.headers['content-encoding']).toBe('gzip');
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.body.slime.idle).toBeDefined();
      const { localeVersion } = (await request(app).get('/api/config')).body;
      expect(localeVersion).toMatch(/^[0-9a-f]{12}$/);
      expect((await request(app).get(`/api/locale/ru?v=${localeVersion}`)).headers['cache-control']).toContain('immutable');
      expect((await request(app).get('/api/locale/ru?v=old')).headers['cache-control']).toBe('no-cache');
    });
  });

  // ── Этап 3: карта ───────────────────────────────────────────────────────────
  describe('карта', () => {
    const post = (name, body = {}) => request(app).post(`/api/action/${name}`).set('Cookie', cookie()).send(body);
    const get = (path) => request(app).get(path).set('Cookie', cookie());
    let hasCanvas = true;
    try { require('canvas'); } catch (err) { hasCanvas = false; }

    beforeAll(async () => {
      await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL, afk = false WHERE id = $1', [slime.id]);
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [USER]);
    });

    test('/api/map: клетка, сезон, 6 стрелок, сцена 19 клеток с фоном, цели «Идти к…», метки, действия', async () => {
      const res = await get('/api/map?lang=ru');
      expect(res.status).toBe(200);
      const m = res.body;
      expect(m.locked).toBeNull();
      expect(m.cell).toMatchObject({ q: slime.q, r: slime.r, terrain: 'meadow', starterZone: true, region: { ru: expect.any(String) } });
      expect(m.climate).toMatchObject({ season: expect.any(String), day: expect.any(Number), weather: expect.any(String) });
      expect(m.arrows).toHaveLength(6);
      expect(m.arrows.find((a) => a.passable)).toMatchObject({ stepMs: expect.any(Number), terrain: expect.any(String) });
      expect(m.scene.tiles).toHaveLength(19);
      expect(m.scene.context.length).toBeGreaterThan(10);
      expect(m.scene.hex).toEqual({ size: 100, squash: 0.66 });
      expect(m.scene.signature).toMatch(/^[0-9a-f]{16}$/);
      expect(m.scene.tiles.find((t) => t.q === slime.q && t.r === slime.r)).toMatchObject({ distance: 0, passable: true });
      expect(m.targets.map((g) => g.kind)).toEqual(expect.arrayContaining(['exit', 'start', 'territory']));
      expect(m.waypoints).toMatchObject({ list: [], max: 3, mastered: false, editable: false, candidates: [] });
      const names = m.actions.map((a) => a.name);
      expect(names).toEqual(expect.arrayContaining(['step', 'move', 'goto']));
      expect(names).not.toContain('waypoint_add');
      expect(m.actions.filter((a) => a.name === 'step').length).toBe(m.arrows.filter((a) => a.passable).length);
    });

    test('картинка карты — JPEG тем же рендерером; с ?v=подпись — кеш на год; ETag → 304', async () => {
      if (!hasCanvas) return;
      const m = (await get('/api/map?lang=ru')).body;
      const img = await get(`/api/map/image?lang=ru&v=${m.scene.signature}`);
      expect(img.status).toBe(200);
      expect(img.headers['content-type']).toBe('image/jpeg');
      expect(img.headers['cache-control']).toContain('immutable');
      expect(img.headers.etag).toBe(`"${m.scene.signature}"`);
      expect((await get('/api/map/image?lang=ru').set('If-None-Match', img.headers.etag)).status).toBe(304);
      expect((await get('/api/map/image?lang=ru')).headers['cache-control']).toBe('private, no-cache');
    });

    test('живая карта: слои ground (JPEG) и top (PNG) со своими ETag, объекты сцены и их спрайты', async () => {
      const m = (await get('/api/map?lang=ru')).body;
      expect(m.motion).toBeNull();
      expect(m.scene.tint).toMatch(/^#[0-9a-f]{6}$/);
      const self = m.scene.objects.filter((o) => o.self);
      expect(self).toHaveLength(1);
      expect(self[0]).toMatchObject({ type: 'slime', h: expect.any(Number), sprite: expect.stringMatching(/^\/api\/map\/sprite\?t=slime&a=slimes%2Fown_[a-z]+/) });
      expect(self[0].sprite).toMatch(/&v=/);
      expect(self[0].shadow).toContain('p=shadow');
      expect((await get('/api/map/image?lang=ru&layer=sky')).status).toBe(400);
      expect((await get('/api/map/sprite?t=slime&a=../../etc&h=50')).status).toBe(400);
      if (!hasCanvas) return;
      const ground = await get(`/api/map/image?lang=ru&layer=ground&v=${m.scene.signature}`);
      expect(ground.status).toBe(200);
      expect(ground.headers['content-type']).toBe('image/jpeg');
      expect(ground.headers.etag).toBe(`"${m.scene.signature}-ground"`);
      expect(ground.headers['cache-control']).toContain('immutable');
      const top = await get(`/api/map/image?lang=ru&layer=top&v=${m.scene.signature}`);
      expect(top.headers['content-type']).toBe('image/png');
      expect(top.headers.etag).toBe(`"${m.scene.signature}-top"`);
      expect((await get('/api/map/image?lang=ru&layer=top').set('If-None-Match', top.headers.etag)).status).toBe(304);
      // Спрайт — без входа (арт), с версией ассетов — кеш на год; повтор — из памяти, те же байты.
      const sprite = await request(app).get(self[0].sprite);
      expect(sprite.status).toBe(200);
      expect(sprite.headers['content-type']).toBe('image/png');
      expect(sprite.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect(Buffer.compare(sprite.body, (await request(app).get(self[0].sprite)).body)).toBe(0);
      expect((await request(app).get(self[0].shadow)).status).toBe(200);
      // Погода — частицами на сайте: вид, сезон, картинки туч и тумана статикой без входа.
      expect(m.scene.weather).toMatchObject({ kind: m.climate.weather, season: m.climate.season, seed: expect.any(Number) });
      const cloud = await request(app).get(m.scene.weather.images.cloud);
      expect(cloud.status).toBe(200);
      expect(cloud.headers['content-type']).toBe('image/png');
      expect(cloud.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect((await request(app).get('/api/map/assets/weather/nope.png')).status).toBe(404);
      // Широкий вид под камеру: радиус 4, без плашки и рамки; картинка того же вида — своя подпись.
      const wide = (await get('/api/map?lang=ru&view=wide')).body;
      expect(wide.scene).toMatchObject({ view: 'wide', chrome: false, width: 1760, height: 1300 });
      expect(wide.scene.tiles.length).toBeGreaterThan(m.scene.tiles.length);
      expect(wide.scene.signature).not.toBe(m.scene.signature);
      expect(wide.scene.weather.lines.length).toBe(2);
      const wideGround = await get(`/api/map/image?lang=ru&view=wide&layer=ground&v=${wide.scene.signature}`);
      expect(wideGround.status).toBe(200);
      expect(wideGround.headers.etag).toBe(`"${wide.scene.signature}-ground"`);
      expect((await get('/api/map?lang=ru&view=huge')).body.scene.view).toBe('bot');
      expect((await request(app).get('/api/map/assets/..%2F..%2Fconstants%2Fmap-render.js')).status).not.toBe(200);
    });

    test('шаг стрелкой — путь; повтор — already_moving ключом move.error_*; в пути только «Стоп»; стоп', async () => {
      const m = (await get('/api/map')).body;
      const step = m.actions.find((a) => a.name === 'step');
      const res = await post('step', { dir: step.dir });
      expect(res.status).toBe(200);
      const s = await players.getSlime(database, slime.id);
      expect(s.activity).toMatchObject({ type: 'move', dir: step.dir, target: { q: step.q, r: step.r } });
      const again = await post('step', { dir: step.dir });
      expect(again.status).toBe(409);
      expect(again.body).toEqual({ error: 'already_moving', key: 'move.error_already_moving' });
      const moving = (await get('/api/map')).body;
      expect(moving.actions).toEqual([{ name: 'stop' }]);
      expect(moving.route).toEqual([{ q: step.q, r: step.r }]);
      // Живая карта: шаг из своей клетки в соседнюю, начало (step_at) и приход (next_at).
      expect(moving.motion).toEqual({ from: { q: slime.q, r: slime.r }, to: { q: step.q, r: step.r }, startsAt: s.activity.step_at, arrivesAt: s.activity.next_at });
      expect(Date.parse(moving.motion.arrivesAt) - Date.parse(moving.motion.startsAt)).toBe(step.stepMs);
      expect((await post('stop')).body.result.stopped).toBe(true);
      expect((await post('step', { dir: 'up' })).status).toBe(400);
    });

    test('клик по клетке — путь из нескольких шагов; «уже здесь» и «не пройти» — ключами; «Идти к…» — к центру стартовой зоны', async () => {
      const m = (await get('/api/map')).body;
      const far = m.scene.tiles.find((t) => t.distance === 2 && t.passable);
      const res = await post('move', { q: far.q, r: far.r });
      expect(res.status).toBe(200);
      expect((await players.getSlime(database, slime.id)).activity.path.length).toBe(2);
      expect((await post('move', { q: slime.q, r: slime.r })).body).toMatchObject({ error: 'already_here', key: 'move.already_here' });
      await post('stop');
      const sea = m.scene.context.find((t) => !t.passable);
      if (sea) expect((await post('move', { q: sea.q, r: sea.r })).body).toMatchObject({ error: 'no_path', key: 'move.error_no_path' });
      const start = m.targets.find((g) => g.kind === 'start');
      if (start.steps === 0) expect((await post('goto', { target: 'start' })).body.error).toBe('already_here');
      else expect((await post('goto', { target: 'start' })).body.ok).toBe(true);
      await post('stop');
      expect((await post('goto', { target: 'x1' })).status).toBe(400);
      expect((await post('goto', { target: 'm999' })).body.key).toBe('move.error_no_path');
    });

    test('метки: без «Странствия» — need_travel ключом; с ним — поставить здесь, назвать, убрать', async () => {
      expect((await post('waypoint_add', { q: slime.q, r: slime.r })).body).toEqual({ error: 'need_travel', key: 'slime.wp_error_need_travel' });
      await items.saveSkill(database, slime.id, 'travel', { practice: 10, manual_successes: 5, mastered_at: new Date() }, new Date());
      const m = (await get('/api/map')).body;
      expect(m.waypoints.editable).toBe(true);
      expect(m.waypoints.candidates[0]).toMatchObject({ q: slime.q, r: slime.r, here: true });
      const added = await post('waypoint_add', { q: slime.q, r: slime.r });
      expect(added.body.ok).toBe(true);
      const id = added.body.result.id;
      expect((await post('waypoint_rename', { id, name: 'Дом' })).body.result).toEqual({ name: 'Дом' });
      const after = (await get('/api/map')).body;
      expect(after.waypoints.list).toEqual([expect.objectContaining({ id, name: 'Дом' })]);
      expect(after.targets.find((g) => g.kind === 'waypoint')).toMatchObject({ key: `m${id}`, name: 'Дом' });
      expect((await post('waypoint_rename', { id, name: '' })).body.key).toBe('slime.wp_error_bad_name');
      expect((await post('waypoint_remove', { id })).body.ok).toBe(true);
      expect((await get('/api/map')).body.waypoints.list).toEqual([]);
    });

    test('путь новичка: карта до шага «eat» закрыта — locked и too_early на шаг', async () => {
      await database.query("UPDATE users SET tutorial = '{}'::jsonb WHERE user_id = $1", [USER]);
      const m = (await get('/api/map')).body;
      expect(m.locked).toMatchObject({ step: 'name', n: 1 });
      expect(m.actions).toBeUndefined();
      expect((await post('step', { dir: 'e' })).body.error).toBe('too_early');
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [USER]);
    });

    test('карта биома: JSON с названием и адресом, картинка; гостю — биом и картинка без cookie', async () => {
      const b = await get('/api/map/biome?lang=ru');
      expect(b.status).toBe(200);
      expect(b.body).toMatchObject({ biome: { ru: expect.any(String) }, where: { territory: { ru: expect.any(String) } }, realms: [], titles: [], afkRoutes: [] });
      const guest = await request(app).get('/api/guest/biome?lang=en');
      expect(guest.status).toBe(200);
      expect(guest.body.biome.en).toBeTruthy();
      if (!hasCanvas) return;
      expect((await get('/api/map/biome/image?lang=ru')).headers['content-type']).toBe('image/jpeg');
      const gi = await request(app).get('/api/guest/biome/image?lang=ru');
      expect(gi.status).toBe(200);
      expect(gi.headers['content-type']).toBe('image/jpeg');
    });
  });

  // ── Этап 4: АФК ────────────────────────────────────────────────────────────
  describe('АФК', () => {
    const post = (name, body = {}) => request(app).post(`/api/action/${name}`).set('Cookie', cookie()).send(body);
    const get = (path) => request(app).get(path).set('Cookie', cookie());
    let scId;

    beforeAll(async () => {
      await database.query("UPDATE slimes SET activity = NULL, activity_event_id = NULL, afk = false, behavior = '{}'::jsonb WHERE id = $1", [slime.id]);
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [USER]);
      // Собирательство освоено — заготовку «Собирать» можно включить.
      await items.saveSkill(database, slime.id, 'foraging', { practice: 5, manual_successes: 5, mastered_at: new Date() }, new Date());
    });

    test('/api/afk: вдохновение тестовое, лимиты, нет сценариев, справочники мастера, действия', async () => {
      const res = await get('/api/afk');
      expect(res.status).toBe(200);
      const m = res.body;
      expect(m).toMatchObject({ afk: false, inspiration: { mode: 'test' }, limits: { scenarios: 3 /* 2 + освоенное собирательство */, steps: 4 }, scenarios: [], reactions: { hpLow: 30, toolBroken: 'skip', attacked: 'fight', badFood: 'eat' } });
      expect(m.presets.map((p) => p.key)).toEqual(['forage_eat', 'hunt_cook', 'craft_all']);
      expect(m.presets[0]).toMatchObject({ resource: 'berries', missing: [] });
      expect(m.editor.goTargets.map((g) => g.kind)).toEqual(expect.arrayContaining(['starter', 'origin', 'shelter', 'storage', 'territory']));
      expect(m.editor.gatherables.find((g) => g.resource === 'berries')).toMatchObject({ skill: 'foraging', mastered: true });
      expect(m.editor.choices).toMatchObject({ gatherCount: [10, 20, 40], tactics: ['counter', 'melee', 'ranged', 'block'], coins: ['coin_copper'] });
      expect(m.actions.map((a) => a.name)).toEqual(expect.arrayContaining(['afk_on', 'scenario_add', 'reaction']));
    });

    test('включить без сценариев — no_scenarios ключом afk.error_*; заготовка, включение сценария и АФК, выключение', async () => {
      expect((await post('afk_on')).body).toEqual({ error: 'no_scenarios', key: 'afk.error_no_scenarios' });
      const added = await post('scenario_add', { preset: 'forage_eat', resource: 'berries', lang: 'ru' });
      expect(added.body.ok).toBe(true);
      scId = added.body.result.id;
      let m = (await get('/api/afk')).body;
      expect(m.scenarios[0]).toMatchObject({ id: scId, name: '🧺 Собирать: 🫐 Ягоды', enabled: false, steps: [{ type: 'gather', resource: 'berries', locked: false }], repeat: true, missing: [] });
      // Общие сценарии рода (GDD §3.5.10): сохранить, имя занято, раздать, удалить.
      expect(m.actions).toContainEqual({ name: 'scenario_share', id: scId });
      const kept = (await post('scenario_share', { id: scId })).body.result;
      expect((await post('scenario_share', { id: scId })).body).toMatchObject({ error: 'shared_name', key: 'afk.error_shared_name' });
      expect((await post('scenario_share', { id: scId, replace: true })).body.result).toEqual({ id: kept.id, replaced: true });
      m = (await get('/api/afk')).body;
      expect(m.shared).toMatchObject({ max: 10, list: [{ id: kept.id, steps: [{ type: 'gather' }], slimes: [{ id: slime.id, status: 'replace' }] }] });
      const noMoney = (await post('shared_apply', { id: kept.id, slimeIds: [slime.id] })).body;
      expect(noMoney).toMatchObject({ error: 'shared_no_money', key: 'afk.error_shared_no_money' });
      expect(m.shared).toMatchObject({ cost: 1, coin: 'coin_copper', have: 0 });
      await require('../../src/repositories/treasury').add(database, slime.house_id, 'coin_copper', 1);
      expect((await post('shared_apply', { id: kept.id, slimeIds: [slime.id] })).body.result).toEqual({ applied: 1, locked: 0, skipped: 0 });
      expect((await post('shared_delete', { id: kept.id })).body.ok).toBe(true);
      m = (await get('/api/afk')).body;
      expect(m.shared.list).toEqual([]);
      scId = m.scenarios[0].id; // копия — новый сценарий, уже включённый
      expect((await post('scenario_toggle', { id: scId })).body.result).toEqual({ enabled: false });
      expect((await post('scenario_toggle', { id: scId })).body.result).toEqual({ enabled: true });
      expect((await post('afk_on')).body.ok).toBe(true);
      m = (await get('/api/afk')).body;
      expect(m.afk).toBe(true);
      expect(m.actions[0]).toEqual({ name: 'afk_off' });
      expect((await post('afk_off')).body.ok).toBe(true);
      expect((await players.getSlime(database, slime.id)).afk).toBe(false);
    });

    test('шаги: добавить с сайта (проверка значений), чужой шаг — bad_step 400, предел шагов — limit, удалить; имя, повтор, порог, сезоны, склад', async () => {
      expect((await post('step_add', { id: scId, step: { type: 'eat' } })).body.result).toEqual({ added: 1 });
      const bad = await post('step_add', { id: scId, step: { type: 'gather', resource: 'berries', until: { kind: 'count', n: 777 } } });
      expect(bad.status).toBe(400);
      expect(bad.body).toMatchObject({ error: 'bad_step', what: 'until' });
      expect((await post('step_add', { id: scId, steps: [{ type: 'go', target: { kind: 'starter' } }, { type: 'hunt', until: { kind: 'wins', n: 3 }, tactic: 'counter' }] })).body.ok).toBe(true);
      const over = await post('step_add', { id: scId, step: { type: 'eat' } });
      expect(over.body).toMatchObject({ error: 'limit', key: 'afk.error_limit', max: 4 });
      let m = (await get('/api/afk')).body;
      expect(m.scenarios[0].steps.map((s) => s.type)).toEqual(['gather', 'eat', 'go', 'hunt']);
      expect(m.scenarios[0].steps[3].locked).toBe(true); // охота не освоена
      expect(m.scenarios[0].missing).toEqual(['hunting']);
      expect((await post('step_delete', { id: scId, index: 3 })).body.ok).toBe(true);
      expect((await post('scenario_rename', { id: scId, name: 'Ягодный круг' })).body.result).toEqual({ name: 'Ягодный круг' });
      expect((await post('scenario_rename', { id: scId, name: '' })).body.key).toBe('afk.error_bad_name');
      await post('scenario_repeat', { id: scId });
      await post('scenario_stop_hp', { id: scId, n: 50 });
      await post('scenario_seasons', { id: scId, seasons: ['spring', 'summer'] });
      await post('scenario_stock', { id: scId, item: 'wood', op: '<', n: 20 });
      m = (await get('/api/afk')).body;
      expect(m.scenarios[0]).toMatchObject({ name: 'Ягодный круг', repeat: false, stopHp: 50, seasons: ['spring', 'summer'], stock: { item: 'wood', op: '<', n: 20 } });
      await post('scenario_stock', { id: scId });
      expect((await get('/api/afk')).body.scenarios[0].stock).toBeNull();
      expect((await post('scenario_stop_hp', { id: scId, n: 42 })).body.key).toBe('afk.error_not_found');
    });

    test('реакции явным значением; порядок и удаление сценария; путь новичка — too_early на включение', async () => {
      await post('reaction', { key: 'hpLow', value: 70 });
      await post('reaction', { key: 'attacked', value: 'flee' });
      await post('reaction', { key: 'badFood', value: 'no_bad' });
      const rawRes = await post('reaction', { key: 'badFood', value: 'raw' });
      expect(rawRes.body).toEqual({ error: 'not_found', key: 'afk.error_not_found' });
      let m = (await get('/api/afk')).body;
      expect(m.reactions).toEqual({ hpLow: 70, toolBroken: 'skip', attacked: 'flee', badFood: 'no_bad', sleepPlace: 'near' });
      const second = (await post('scenario_add', { preset: null, lang: 'en' })).body.result.id;
      m = (await get('/api/afk')).body;
      expect(m.scenarios.map((s) => s.id)).toEqual([scId, second]);
      expect(m.scenarios[1].name).toBe('My scenario 2');
      await post('scenario_up', { id: second });
      expect((await get('/api/afk')).body.scenarios.map((s) => s.id)).toEqual([second, scId]);
      expect((await post('scenario_delete', { id: second })).body.ok).toBe(true);
      expect((await get('/api/afk')).body.scenarios).toHaveLength(1);
      await database.query("UPDATE users SET tutorial = jsonb_build_object('steps', jsonb_build_object('name', now(), 'gather', now(), 'eat', now(), 'master', now())) WHERE user_id = $1", [USER]);
      expect((await post('afk_on')).body.error).toBe('too_early');
      expect((await get('/api/afk')).body.actions.map((a) => a.name)).not.toContain('reaction');
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [USER]);
    });
  });

  describe('род', () => {
    const post = (name, body = {}) => request(app).post(`/api/action/${name}`).set('Cookie', cookie()).send(body);
    const get = (path) => request(app).get(path).set('Cookie', cookie());
    const land = require('../../src/repositories/land');
    let hutId;
    let storageHut;

    beforeAll(async () => {
      await database.query("UPDATE slimes SET activity = NULL, activity_event_id = NULL, afk = false, fatigue = 0, behavior = '{}'::jsonb WHERE id = $1", [slime.id]);
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [USER]);
      await database.query("DELETE FROM items WHERE container_type = 'slime' AND container_id = $1 AND type_key IN ('herbs', 'wood', 'berries')", [slime.id]);
      await items.addToInventory(database, slime.id, { typeKey: 'herbs', quantity: 30, quality: 3 });
      await items.addToInventory(database, slime.id, { typeKey: 'wood', quantity: 4, quality: 3 });
      await items.addToInventory(database, slime.id, { typeKey: 'berries', quantity: 3, quality: 1 });
    });

    test('/api/house: род без имени, один слайм, статус нового, владений нет, земля — стартовая зона с шалашом; действия', async () => {
      const res = await get('/api/house');
      expect(res.status).toBe(200);
      const m = res.body;
      expect(m.house).toMatchObject({ name: null, nameRules: { min: 2, max: 28 }, nextSlime: { ok: false, full: false, count: 1 }, emojiSet: 64 });
      expect(m.house.slimes).toHaveLength(1);
      expect(m.house.slimes[0]).toMatchObject({ id: slime.id, emoji: null, inspired: true, job: null, territory: { ru: expect.any(String) } });
      expect(m.house.emojis.length).toBeGreaterThanOrEqual(128);
      expect(m.holdings).toMatchObject({ territories: [], attention: { neglected: 0, stalled: 0, applications: 0, debt: 0 }, storages: [], coins: [] });
      expect(m.holdings).toMatchObject({ upkeep: {}, roads: 0 });
      // Дорога рода — в недельном содержании владений: 1 камень (GDD §8.7, баг владельца 2027-01-02).
      await database.query('INSERT INTO roads (aq, ar, bq, br, house_id) VALUES (900, 900, 901, 900, $1)', [slime.house_id]);
      expect((await get('/api/house')).body.holdings).toMatchObject({ territories: [], upkeep: { stone: 1 }, roads: 1 });
      await database.query('DELETE FROM roads WHERE aq = 900 AND ar = 900');
      expect(m.land).toMatchObject({ starterZone: true, owner: null, can: { hut: true, manor: false, building: false, access: false }, kinds: [], hutAsk: null });
      expect(m.land.exit).toMatchObject({ xy: { x: expect.any(Number) } });
      const names = m.actions.map((a) => a.name);
      expect(names).toEqual(expect.arrayContaining(['house_rename', 'slime_emoji', 'slime_new', 'site_new', 'goto', 'bell_ring']));
      expect(m.bell).toMatchObject({ cost: 5, coin: 'coin_copper', hours: 12, wait: 60, readyAt: null, points: [], slimes: [{ id: slime.id, reason: null }] });
      expect((await post('bell_ring', { point: 'm1', slimeIds: [slime.id] })).body).toMatchObject({ error: 'no_point', key: 'bell.error_no_point' });
      expect((await post('bell_ring', { point: 'm1', slimeIds: 'x' })).status).toBe(400);
      // Места колокола: у усадьбы — вид (замок) и своё название (баг игрока 2027-01-02).
      const { rows: [mb] } = await database.query("INSERT INTO buildings (territory_id, q, r, kind, house_id, status, state, name) VALUES ($1, $2, $3, 'manor', $4, 'active', '{\"level\":2}', 'Тихий угол') RETURNING id", [slime.territory_id, slime.q, slime.r, slime.house_id]);
      expect((await get('/api/house')).body.bell.points).toEqual([expect.objectContaining({ key: `m${mb.id}`, kind: 'manor', look: 'castle', name: 'Тихий угол', territory: { ru: expect.any(String), en: expect.any(String) } })]);
      await database.query('DELETE FROM buildings WHERE id = $1', [mb.id]);
      expect(names).not.toContain('land_access');
      expect(m.actions.find((a) => a.name === 'site_new')).toMatchObject({ kind: 'hut', cost: { herbs: 30 }, ask: false });
    });

    test('имя рода: плохое — ключом slimes.house_name_invalid, годное — сохранено; значок из набора, чужой — 400; новый слайм — threshold', async () => {
      expect((await post('house_rename', { name: 'x' })).body).toMatchObject({ error: 'house_name_invalid', key: 'slimes.house_name_invalid', min: 2, max: 28 });
      expect((await post('house_rename', { name: '  Тестовый  род ' })).body.result).toEqual({ name: 'Тестовый род', price: 0 });
      expect((await get('/api/me')).body.house.name).toBe('Тестовый род');
      expect((await post('slime_emoji', { slimeId: slime.id, emoji: '🐸' })).body.result).toEqual({ emoji: '🐸' });
      expect((await get('/api/house')).body.house.slimes[0].emoji).toBe('🐸');
      expect((await post('slime_emoji', { slimeId: slime.id, emoji: 'zzz' })).status).toBe(400);
      expect((await post('slime_emoji', { slimeId: slime.id, emoji: null })).body.result).toEqual({ emoji: null });
      expect((await post('slime_new', { lang: 'ru' })).body).toEqual({ error: 'threshold', key: 'inspiration.error_threshold' });
    });

    test('стройка шалаша: заложить, карточка с потребностями, сдать часть и всё, строить (ручное), nothing_needed, отменить — травы вернулись', async () => {
      const made = await post('site_new', { kind: 'hut' });
      expect(made.body.ok).toBe(true);
      hutId = made.body.result.id;
      let m = (await get('/api/house')).body;
      expect(m.holdings.territories[0].buildings[0]).toMatchObject({ id: hutId, kind: 'hut', status: 'site', pct: 0, stalled: true, here: true, steps: 0 });
      expect(m.holdings.attention.stalled).toBe(1);
      expect(m.land.buildings[0]).toMatchObject({ id: hutId, own: true, here: true, pct: 0 });
      expect(m.land.can.hut).toBe(false);
      let b = (await get(`/api/house/building/${hutId}`)).body;
      expect(b).toMatchObject({ kind: 'hut', status: 'site', own: true, here: true, site: { pct: 0, builder: 0, need: [{ type: 'herbs', used: 0, stock: 0, total: 30, have: 30 }] }, storage: null, jobPost: null });
      expect(b.actions.map((a) => a.name)).toEqual(['building_name', 'site_deliver', 'site_cancel']);
      // «Дела»: сдать материалы, не открывая «Землю» (пожелание P4).
      expect((await get('/api/work')).body.actions.find((a) => a.name === 'site_deliver'))
        .toMatchObject({ id: hutId, kind: 'hut', foreign: false, pct: 0, list: [{ type: 'herbs', n: 30 }] });
      expect((await post('site_deliver', { id: hutId, type: 'herbs', quantity: 10 })).body.result).toEqual({ moved: { herbs: 10 } });
      b = (await get(`/api/house/building/${hutId}`)).body;
      expect(b.site.need[0]).toMatchObject({ stock: 10, have: 20 });
      expect(b.actions.map((a) => a.name)).toEqual(['building_name', 'site_deliver', 'build', 'site_cancel']);
      expect((await post('build', { id: hutId })).body.ok).toBe(true);
      expect((await players.getSlime(database, slime.id)).activity.type).toBe('build');
      await post('stop');
      expect((await post('site_deliver', { id: hutId })).body.result).toEqual({ moved: { herbs: 20 } });
      expect((await get('/api/work')).body.actions.some((a) => a.name === 'site_deliver')).toBe(false);
      expect((await post('site_deliver', { id: hutId })).body).toEqual({ error: 'nothing_needed', key: 'land.error_nothing_needed' });
      expect((await post('site_cancel', { id: hutId })).body.result).toEqual({ cancelled: true });
      expect((await post('site_cancel', { id: hutId })).body.key).toBe('land.error_not_site');
      expect((await items.countByType(database, slime.id)).herbs).toBe(30);
      expect((await get('/api/house')).body.holdings.territories).toEqual([]);
      expect((await get(`/api/house/building/${hutId}`)).status).toBe(404);
    });

    test('склад и ночлег шалаша: положить, взять, всё кроме еды, заселиться; цена комнаты в шалаше — no_access', async () => {
      storageHut = (await post('site_new', { kind: 'hut' })).body.result.id;
      await land.setStatus(database, storageHut, 'active', { completedAt: new Date() });
      let b = (await get(`/api/house/building/${storageHut}`)).body;
      expect(b).toMatchObject({ status: 'active', durability: { value: 100, max: 100 }, storage: { content: [], types: 0, max: 10, usable: true }, shelter: { occupants: 0, capacity: 2, home: true, mine: null, rent: null } });
      expect(b.hutUntil).toEqual(expect.any(String));
      const names = b.actions.map((a) => a.name);
      expect(names).toEqual(expect.arrayContaining(['storage_put', 'storage_put_all', 'settle']));
      expect(names).not.toContain('storage_take');
      const wood = b.storage.inventory.find((i) => i.typeKey === 'wood');
      expect((await post('storage_put', { storageId: storageHut, itemId: wood.id, quantity: 2 })).body.result).toMatchObject({ typeKey: 'wood', quantity: 2 });
      b = (await get(`/api/house/building/${storageHut}`)).body;
      expect(b.storage.content).toEqual([expect.objectContaining({ typeKey: 'wood', quantity: 2 })]);
      expect((await post('storage_take', { storageId: storageHut, itemId: b.storage.content[0].id, quantity: 1 })).body.result).toMatchObject({ typeKey: 'wood', quantity: 1 });
      // P5: выбросить и что принимать — действиями сайта.
      expect((await post('storage_put', { storageId: storageHut, itemId: wood.id, quantity: 1 })).status).toBe(200);
      b = (await get(`/api/house/building/${storageHut}`)).body;
      expect(b.actions.map((a) => a.name)).toEqual(expect.arrayContaining(['storage_discard', 'storage_accept']));
      expect((await post('storage_discard', { storageId: storageHut, itemId: b.storage.content[0].id, quantity: 1 })).body.result).toEqual({ typeKey: 'wood', quantity: 1 });
      expect((await post('storage_accept', { storageId: storageHut, typeKey: 'wood', accept: false })).body.result).toEqual({ refused: ['wood'] });
      expect((await post('storage_put', { storageId: storageHut, itemId: wood.id, quantity: 1 })).status).toBe(409);
      expect((await post('storage_accept', { storageId: storageHut, typeKey: 'wood', accept: true })).body.result).toEqual({ refused: [] });
      const all = await post('storage_put_all', { storageId: storageHut, mode: 'nofood' });
      expect(all.body.result.moved).toBeGreaterThan(0);
      b = (await get(`/api/house/building/${storageHut}`)).body;
      expect(b.storage.content.some((i) => i.typeKey === 'berries')).toBe(false);
      expect(b.storage.content.some((i) => i.typeKey === 'herbs')).toBe(true);
      expect((await post('settle', { id: storageHut })).body.result).toEqual({ settled: true });
      expect((await get(`/api/house/building/${storageHut}`)).body.shelter.mine).toEqual({ until: null });
      expect((await post('room_price', { id: storageHut, coin: 'coin_copper', price: 5 })).body).toEqual({ error: 'no_access', key: 'house.error_no_access' });
      const h = (await get('/api/house')).body;
      expect(h.holdings.storages[0]).toMatchObject({ id: storageHut, kind: 'hut', max: 10, types: b.storage.content.length ? expect.any(Number) : 0 });
      expect((await post('storage_take', { storageId: storageHut, itemId: 999999 })).body).toEqual({ error: 'no_item', key: 'house.error_no_item' });
    });

    test('работа: вакансия в своём складе, условия из списков (чужое — bad_term), нанять своего, уволиться, закрыть; доступ не владельцу — not_owner', async () => {
      const cell = await database.query('SELECT territory_id FROM cells WHERE q = $1 AND r = $2', [slime.q, slime.r]);
      const s = await players.getSlime(database, slime.id);
      const { rows: [st] } = await database.query(
        "INSERT INTO buildings (territory_id, q, r, kind, house_id, status, completed_at) VALUES ($1, $2, $3, 'storage', $4, 'active', now()) RETURNING id",
        [cell.rows[0].territory_id, s.q, s.r, house.id]
      );
      st.id = Number(st.id);
      let b = (await get(`/api/house/building/${st.id}`)).body;
      expect(b.jobPost).toMatchObject({ post: 'storekeeper', skill: 'guarding', defaultMin: 0, job: null, choices: { practiceSteps: [0, 25, 50, 100, 250], salaryAmounts: [0, 1, 2, 3, 5, 10] } });
      expect(b.actions.find((a) => a.name === 'job_open')).toEqual({ name: 'job_open', buildingId: st.id, post: 'storekeeper' });
      const jobId = (await post('job_open', { buildingId: st.id })).body.result.id;
      expect((await post('job_open', { buildingId: st.id })).body).toEqual({ error: 'exists', key: 'job.error_exists' });
      b = (await get(`/api/house/building/${st.id}`)).body;
      expect(b.jobPost.job).toMatchObject({ id: jobId, minPractice: 0, salaryAmount: 0, slimeId: null, applications: [], candidates: [{ id: slime.id }] });
      expect(b.actions.map((a) => a.name)).toEqual(expect.arrayContaining(['job_terms', 'job_hire_own', 'job_close']));
      expect((await post('job_terms', { jobId, salaryAmount: 7 })).body).toMatchObject({ error: 'bad_term', key: 'job.error_bad_term' });
      expect((await post('job_terms', { jobId, salaryAmount: 2, minPractice: 25 })).body.result).toEqual({ minPractice: 25, salaryAmount: 2 });
      expect((await post('job_hire_own', { jobId, workerId: slime.id })).body).toMatchObject({ error: 'skill', key: 'job.error_skill', min: 25 });
      await post('job_terms', { jobId, minPractice: 0 });
      expect((await post('job_hire_own', { jobId, workerId: slime.id })).body.result).toEqual({ name: slime.name });
      b = (await get(`/api/house/building/${st.id}`)).body;
      expect(b.jobPost.job).toMatchObject({ slimeId: slime.id, workerName: slime.name, hours: 0, quota: 12, workerRealm: null });
      const { rows: [hn] } = await database.query('SELECT name FROM houses WHERE id = $1', [house.id]);
      expect(b.jobPost.job.workerHouse).toBe(hn.name || null); // работник — с родом (GDD §3.14.1)
      expect(b.actions.map((a) => a.name)).toEqual(expect.arrayContaining(['job_fire', 'job_quit', 'shift']));
      expect((await get('/api/house')).body.house.slimes[0].job).toMatchObject({ post: 'storekeeper', kind: 'storage' });
      expect((await post('job_quit')).body.result).toEqual({ quit: true });
      expect((await post('job_close', { jobId })).body.result).toEqual({ closed: true });
      expect((await post('land_access', { access: 'closed' })).body).toEqual({ error: 'not_owner', key: 'land.error_not_owner' });
      expect((await post('land_pk', { forbidden: true })).body.key).toBe('land.error_not_owner');
      await database.query('DELETE FROM buildings WHERE id = $1', [st.id]);
      // Путь новичка: род закрыт до конца пути — locked и too_early.
      await database.query("UPDATE users SET tutorial = jsonb_build_object('steps', jsonb_build_object('name', now())) WHERE user_id = $1", [USER]);
      expect((await get('/api/house')).body.locked).toMatchObject({ step: 'gather', n: 2, total: 8 });
      expect((await post('house_rename', { name: 'Ранний род' })).body.error).toBe('too_early');
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [USER]);
    });
  });

  describe('торг и страна', () => {
    const post = (name, body = {}) => request(app).post(`/api/action/${name}`).set('Cookie', cookie()).send(body);
    const get = (path) => request(app).get(path).set('Cookie', cookie());
    let marketId;
    let boardId;
    let boardCell;
    let homeCell;
    let other; // слайм другого рода на той же клетке

    beforeAll(async () => {
      await database.query("UPDATE slimes SET activity = NULL, activity_event_id = NULL, afk = false, fatigue = 0 WHERE id = $1", [slime.id]);
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [USER]);
      await database.query("DELETE FROM items WHERE container_type = 'slime' AND container_id = $1 AND type_key IN ('coin_copper', 'wood')", [slime.id]);
      await items.addToInventory(database, slime.id, { typeKey: 'coin_copper', quantity: 20, quality: 3 });
      await items.addToInventory(database, slime.id, { typeKey: 'wood', quantity: 6, quality: 3 });
      const s = await players.getSlime(database, slime.id);
      const cell = await database.query('SELECT territory_id FROM cells WHERE q = $1 AND r = $2', [s.q, s.r]);
      // Одна главная постройка на клетку: рынок — на клетке слайма, доска — на соседней (к ней слайм сходит).
      const ins = async (kind, q, r) => Number((await database.query(
        "INSERT INTO buildings (territory_id, q, r, kind, house_id, status, completed_at) VALUES ($1, $2, $3, $4, $5, 'active', now()) RETURNING id",
        [cell.rows[0].territory_id, q, r, kind, house.id]
      )).rows[0].id);
      marketId = await ins('market', s.q, s.r);
      boardCell = (await database.query('SELECT q, r FROM cells WHERE territory_id = $1 AND (q, r) <> ($2, $3) AND terrain NOT IN (\'water\', \'mountain\') ORDER BY abs(q - $2) + abs(r - $3) LIMIT 1', [cell.rows[0].territory_id, s.q, s.r])).rows[0];
      boardId = await ins('quest_board', boardCell.q, boardCell.r);
      homeCell = { q: s.q, r: s.r };
      const second = await ensurePlayer(database, { userId: USER + 7, firstName: 'Сосед', language: 'ru' });
      other = second.slime;
      await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [other.id, s.q, s.r]);
    });

    afterAll(async () => {
      await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, homeCell.q, homeCell.r]);
      await database.query('DELETE FROM market_lots WHERE market_id = $1', [marketId]);
      await database.query('DELETE FROM quests WHERE board_id = $1', [boardId]);
      await database.query('DELETE FROM buildings WHERE id = ANY($1::bigint[])', [[marketId, boardId]]);
    });

    test('/api/trade: рынок на клетке (пусто, выставить), аукцион (запас, нечего продать), обмен (сосед рядом), доска (мастер); действия', async () => {
      const res = await get('/api/trade');
      expect(res.status).toBe(200);
      const m = res.body;
      expect(m.market).toMatchObject({ id: marketId, own: true, commission: 5, lots: [], mine: [], account: [], limit: 10, rules: { coins: ['coin_copper'], prices: [1, 2, 3, 5, 10, 20] } });
      expect(m.market.sell.inventory.some((i) => i.typeKey === 'wood')).toBe(true);
      expect(m.auction).toMatchObject({ lots: [], sellable: { territories: [], slimes: [] }, rules: { days: [1, 3, 7], steps: [1, 7, 30] } });
      expect(m.trade).toMatchObject({ current: null, nearby: expect.arrayContaining([expect.objectContaining({ id: other.id, name: other.name })]) });
      expect(m.quests).toEqual({ mine: [], board: null, perTaker: 3 }); // доски на этой клетке нет
      const names = m.actions.map((a) => a.name);
      expect(names).toEqual(expect.arrayContaining(['market_list', 'market_commission', 'trade_open', 'trade_open_remote']));
      expect(names).not.toContain('auction_list');
      expect(names).not.toContain('quest_post');
    });

    test('рынок: выставить (сбор), свои лоты, забрать, комиссия владельца; чужая цена — 400; аукцион: последний слайм — last_slime', async () => {
      const wood = (await get('/api/trade')).body.market.sell.inventory.find((i) => i.typeKey === 'wood');
      expect((await post('market_list', { itemId: wood.id, quantity: 2, coin: 'coin_copper', price: 7 })).status).toBe(400);
      expect((await post('market_list', { itemId: wood.id, quantity: 2, coin: 'coin_copper', price: 5 })).body.result).toEqual({ fee: 1, coin: 'coin_copper' });
      let m = (await get('/api/trade')).body;
      expect(m.market.mine).toEqual([expect.objectContaining({ typeKey: 'wood', quantity: 2, price: 5, expired: false })]);
      expect(m.market.lots).toEqual([]); // свой лот покупателю не показывается
      expect(m.actions.find((a) => a.name === 'market_take')).toMatchObject({ lotId: m.market.mine[0].id });
      expect((await post('market_take', { lotId: m.market.mine[0].id })).body.result).toEqual({ taken: true });
      expect((await items.countByType(database, slime.id)).wood).toBe(6);
      expect((await post('market_commission', { pct: 10 })).body.result).toEqual({ pct: 10 });
      expect((await get('/api/trade')).body.market.commission).toBe(10);
      expect((await post('market_buy', { lotId: 999999 })).body).toEqual({ error: 'lot_closed', key: 'market.error_lot_closed' });
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [USER + 7]);
      expect((await post('auction_list', { kind: 'slime', id: slime.id, startDays: 7, buyoutMul: 0, days: 3 })).body).toEqual({ error: 'last_slime', key: 'auction.error_last_slime' });
      expect((await post('auction_bid', { lotId: 999999, days: 7 })).body.key).toBe('auction.error_closed');
    });

    test('обмен: предложить соседу, положить и забрать вещь, подтвердить (ждём), отменить; имя на расстоянии не найдено — ключом', async () => {
      expect((await post('trade_open_remote', { name: 'Нет такого слайма' })).body).toMatchObject({ error: 'not_found', key: 'trade.remote_not_found', name: 'Нет такого слайма' });
      const opened = await post('trade_open', { targetId: other.id });
      expect(opened.body.ok).toBe(true);
      const tradeId = opened.body.result.id;
      let m = (await get('/api/trade')).body;
      expect(m.trade.current).toMatchObject({ id: tradeId, remote: false, status: 'open', me: { id: slime.id }, other: { id: other.id }, mine: [], theirs: [], myOk: false, theirOk: false });
      expect(m.actions.map((a) => a.name)).toEqual(expect.arrayContaining(['trade_put', 'trade_confirm', 'trade_cancel']));
      expect(m.actions.map((a) => a.name)).not.toContain('trade_open');
      const put = m.actions.find((a) => a.name === 'trade_put' && a.typeKey === 'wood');
      expect((await post('trade_put', { tradeId, itemId: put.itemId, quantity: 1 })).body.result).toEqual({ put: true });
      m = (await get('/api/trade')).body;
      expect(m.trade.current.mine).toEqual([expect.objectContaining({ typeKey: 'wood', quantity: 1 })]);
      expect((await post('trade_take_back', { tradeId, itemId: m.trade.current.mine[0].id })).body.result).toEqual({ taken: true });
      expect((await post('trade_confirm', { tradeId })).body.result).toEqual({ done: false });
      expect((await get('/api/trade')).body.trade.current.myOk).toBe(true);
      expect((await post('trade_cancel', { tradeId })).body.result).toEqual({ cancelled: true });
      expect((await get('/api/trade')).body.trade.current).toBeNull();
      expect((await items.countByType(database, slime.id)).wood).toBe(6);
    });

    test('квесты: у доски — мастер; повесить (эскроу из казны), моё объявление, снять — монеты в казну (GDD §4.4.1); сбор доски из списка', async () => {
      await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, boardCell.q, boardCell.r]);
      const first = (await get('/api/trade')).body;
      expect(first.quests.board).toMatchObject({ id: boardId, own: true, fee: { coin: 'coin_copper', amount: 2 }, open: [], posted: [], box: [] });
      expect(first.quests.board.wizard.targets.gather).toContain('berries');
      expect(first.market).toBeNull();
      expect(first.actions.map((a) => a.name)).toEqual(expect.arrayContaining(['quest_post', 'quest_fee']));
      const before = (await items.spendable(database, slime.id)).coin_copper;
      const posted = await post('quest_post', { template: 'gather', target: 'berries', n: 5, coin: 'coin_copper', amount: 2, days: 1, repeats: 1 });
      expect(posted.body.result).toMatchObject({ fee: 0 });
      const qid = posted.body.result.id;
      expect((await items.spendable(database, slime.id)).coin_copper).toBe(before - 2);
      let m = (await get('/api/trade')).body;
      expect(m.quests.board.posted).toEqual([expect.objectContaining({ id: qid, template: 'gather', status: 'open', reward: { coin: 'coin_copper', amount: 2 }, title: expect.objectContaining({ ru: expect.stringMatching(/Ягоды.*×5/) }) })]);
      expect(m.actions.find((a) => a.name === 'quest_cancel')).toEqual({ name: 'quest_cancel', id: qid });
      expect((await post('quest_post', { template: 'gather', target: 'nope', n: 5, coin: 'coin_copper', amount: 2, days: 1 })).body.key).toBe('quest.error_bad_params');
      expect((await post('quest_cancel', { id: qid })).body.result).toEqual({ cancelled: true });
      m = (await get('/api/trade')).body;
      expect(m.quests.board.box).toEqual([]);
      expect((await items.spendable(database, slime.id)).coin_copper).toBe(before);
      expect((await post('quest_fee', { coin: 'coin_copper', amount: 7 })).status).toBe(400);
      expect((await post('quest_fee', { coin: 'coin_copper', amount: 5 })).body.result).toEqual({ coin: 'coin_copper', amount: 5 });
      expect((await get('/api/trade')).body.quests.board.fee.amount).toBe(5);
      await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, homeCell.q, homeCell.r]);
    });

    test('/api/politics: рейтинги, карточка рода, поиск; без входа — 401; нет рода — 404', async () => {
      expect((await request(app).get('/api/politics/ratings')).status).toBe(401);
      expect((await get('/api/politics/ratings')).body).toEqual({ countries: expect.any(Array), houses: expect.any(Array) });
      const card = (await get(`/api/politics/house/${house.id}`)).body;
      expect(card).toMatchObject({ id: house.id, own: true, relation: 'own', offers: [], casus: [] });
      expect((await get('/api/politics/house/999999')).status).toBe(404);
      expect((await get('/api/politics/find?name=%D0%BD%D0%B5%D1%82%20%D1%82%D0%B0%D0%BA%D0%BE%D0%B3%D0%BE')).status).toBe(404);
      expect((await post('realm_break', { houseId: 999999 })).body).toEqual({ error: 'not_allied', key: 'realm.error_not_allied' });
    });

    test('/api/realm: без земли — нет страны, присяга; ошибки ключами; отряд: позвать соседа; ПК в стартовой зоне закрыт', async () => {
      let m = (await get('/api/realm')).body;
      expect(m.realm).toMatchObject({ hasRealm: false, knight: false, country: null, ruler: true, pending: [], titles: [], vassals: [] });
      expect(m.science).toBeNull();
      expect(m.war).toMatchObject({ wars: [], calls: [], casus: [], siegeHere: false, rules: { holdDays: 3, coin: 'coin_copper' } });
      expect(m.party).toMatchObject({ current: null, pending: [], max: 5 });
      expect(m.pvp).toMatchObject({ starterZone: true, pkForbidden: false, outlaw: false, fight: null, targets: expect.arrayContaining([expect.objectContaining({ id: other.id, name: other.name, outlaw: false })]) });
      const names = m.actions.map((a) => a.name);
      expect(names).toEqual(expect.arrayContaining(['realm_propose', 'party_invite']));
      expect(names).not.toContain('pvp_attack'); // стартовая зона
      expect(names).not.toContain('war_declare');
      expect((await post('realm_propose', { kind: 'oath', house: 'Нет такого рода' })).body).toEqual({ error: 'not_found', key: 'realm.error_not_found' });
      expect((await post('realm_name', { name: 'Великая' })).body).toEqual({ error: 'no_realm', key: 'realm.error_no_realm' });
      expect((await post('realm_tax', { houseId: 1, rate: 33 })).status).toBe(400);
      expect((await post('war_declare', { casus: 'title', defenderId: 1, territoryId: 1 })).body.key).toBe('realm.error_no_realm');
      expect((await post('party_invite', { name: 'Нет такого' })).body).toEqual({ error: 'not_found', key: 'party.error_not_found', max: 5 });
      expect((await post('party_invite', { name: other.name })).body.result).toEqual({ invited: true });
      m = (await get('/api/realm')).body;
      expect(m.party.current).toMatchObject({ leader: true, guard: false, members: [{ id: slime.id, name: slime.name }] });
      expect(m.actions.map((a) => a.name)).toEqual(expect.arrayContaining(['party_guard', 'party_leave']));
      expect((await post('party_guard')).body.result).toEqual({ guard: true });
      expect((await post('party_leave')).body.result).toEqual({ left: true });
      expect((await get('/api/realm')).body.party.current).toBeNull();
      expect((await post('pvp_attack', { targetId: other.id })).body).toMatchObject({ error: 'starter_zone', key: 'pvp.error_starter_zone' });
      expect((await post('pvp_turn', { action: 'melee' })).body).toMatchObject({ error: 'not_fighting', key: 'pvp.error_not_fighting' });
      expect((await post('siege')).body.error).toBe('no_war');
    });
  });

  // ── Этап 7: бой и охота, путь новичка, книги, вдохновение, уведомления, лента, справочник ──
  describe('бой, книги, уведомления и справочник', () => {
    const post = (name, body = {}) => request(app).post(`/api/action/${name}`).set('Cookie', cookie()).send(body);
    const get = (path) => request(app).get(path).set('Cookie', cookie());
    const reserves = require('../../src/repositories/reserves');
    const bookService = require('../../src/services/bookService');
    const inspirationRepo = require('../../src/repositories/inspiration');
    const { MILESTONES } = require('../../src/constants/skills');
    const { SECTIONS } = require('../../src/views/guideView');
    const { SLIME_NAME } = require('../../src/constants/sim');
    let territoryId;

    const freeSlime = async () => {
      await database.query("UPDATE scheduled_events SET status = 'cancelled' WHERE status = 'pending' AND (payload->>'slimeId')::bigint = $1", [slime.id]);
      await database.query("UPDATE slimes SET activity = NULL, activity_event_id = NULL, afk = false, fatigue = 0, state = 'alive', hp = 100, hp_at = now() WHERE id = $1", [slime.id]);
    };

    beforeAll(async () => {
      await freeSlime();
      const s = await players.getSlime(database, slime.id);
      territoryId = (await database.query('SELECT territory_id FROM cells WHERE q = $1 AND r = $2', [s.q, s.r])).rows[0].territory_id;
      await database.query("UPDATE users SET tutorial = '{}'::jsonb WHERE user_id = $1", [USER]);
    });

    afterAll(async () => {
      await freeSlime();
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()), accessible = false WHERE user_id = $1", [USER]);
      await database.query('UPDATE raid_bosses SET defeated_at = now() WHERE territory_id = $1 AND defeated_at IS NULL', [territoryId]);
    });

    test('путь новичка на сайте: шаг «имя», имя формой (ошибки ключами) закрывает шаг; «оставить имя»; пропуск открывает всё', async () => {
      let p = (await get('/api/profile')).body;
      expect(p.tutorial).toMatchObject({ step: 'name', n: 1, total: 8, section: null });
      expect(p.tutorial.steps.map((x) => x.key)).toEqual(['name', 'gather', 'eat', 'master', 'scenario', 'inspiration', 'afk', 'digest']);
      expect(p.books).toBeNull(); // до конца пути
      expect(p.inspiration).toBeNull();
      expect(p.notify).toBeNull();
      expect(p.actions.map((a) => a.name)).toEqual(['slime_rename', 'tutorial_keep_name', 'tutorial_skip', 'accessible']);
      expect((await get('/api/slime')).body.tutorial).toEqual({ step: 'name', n: 1, total: 8 });

      expect((await post('slime_rename', { name: '!' })).body).toEqual({ error: 'bad_name', key: 'slime.rename_invalid', min: SLIME_NAME.minLength, max: SLIME_NAME.maxLength });
      const taken = (await ensurePlayer(database, { userId: USER + 9, firstName: 'Чужой', language: 'ru' })).slime.name;
      expect((await post('slime_rename', { name: taken })).body).toEqual({ error: 'name_taken', key: 'slime.rename_taken', name: taken });
      expect((await post('slime_rename', { name: 'Веб Слайм' })).body.result).toEqual({ name: 'Веб Слайм', price: 0 });
      p = (await get('/api/profile')).body;
      expect(p.slime.name).toBe('Веб Слайм');
      expect(p.tutorial.step).toBe('gather');
      expect(p.actions.map((a) => a.name)).toEqual(['slime_rename', 'tutorial_skip', 'accessible']);

      await database.query("UPDATE users SET tutorial = '{}'::jsonb WHERE user_id = $1", [USER]);
      expect((await post('tutorial_keep_name')).body.result).toEqual({ done: true });
      expect((await get('/api/profile')).body.tutorial.step).toBe('gather');
      expect((await post('hunt')).body).toMatchObject({ error: 'too_early', step: 'gather' }); // охота — с конца пути
      expect((await post('tutorial_skip')).body.result).toEqual({ skipped: true });
      p = (await get('/api/profile')).body;
      expect(p.tutorial).toBeNull();
      expect(p.books).not.toBeNull();
      expect(p.notify).not.toBeNull();
      expect((await post('tutorial_skip')).body.result).toEqual({ skipped: false });
    });

    test('бой с боссом: вылазка → снимок боя в /api/work с четырьмя ходами → ход до исхода; ошибки ключами', async () => {
      const boss = await reserves.spawnBoss(database, { territoryId, resource: 'berries', bossKey: 'thorn_giant', hp: 1, at: new Date() });
      let w = (await get('/api/work')).body;
      expect(w.bosses).toEqual([expect.objectContaining({ id: Number(boss.id), bossKey: 'thorn_giant', resource: 'berries', hp: 1, hpMax: 1, ruins: false })]);
      expect(w.fight).toBeNull();
      expect(w.actions.find((a) => a.name === 'raid')).toEqual({ name: 'raid', bossId: Number(boss.id), bossKey: 'thorn_giant', ruins: false });
      expect((await post('raid', { bossId: 999999 })).body).toEqual({ error: 'no_boss', key: 'fight.error_no_boss' });
      expect((await post('fight_turn', { action: 'melee' })).body).toEqual({ error: 'not_fighting', key: 'fight.error_not_fighting' });

      const started = (await post('raid', { bossId: Number(boss.id) })).body.result;
      expect(started).toMatchObject({ found: true, outcome: 'start', monster: 'thorn_giant', activity: { round: 1, monsterHp: 1, monsterMax: 1 }, hp: expect.any(Number) });
      w = (await get('/api/work')).body;
      expect(w.fight).toMatchObject({ monster: 'thorn_giant', round: 1, monsterHp: 1, monsterMax: 1, boss: Number(boss.id), afk: false, last: null, turnSeconds: 30 });
      expect(w.fight.turnUntil).toBeTruthy();
      expect(w.slime.activity).toMatchObject({ type: 'fight', textKey: 'slime.fighting' });
      expect(w.actions).toEqual(['melee', 'ranged', 'block', 'flee'].map((action) => ({ name: 'fight_turn', action })));
      expect((await post('fight_turn', { action: 'kick' })).status).toBe(400);
      expect((await post('raid', { bossId: Number(boss.id) })).body).toEqual({ error: 'busy', key: 'fight.error_busy' });

      let r;
      for (let i = 0; i < 40; i++) {
        r = (await post('fight_turn', { action: 'melee' })).body.result;
        expect(r).toMatchObject({ monster: 'thorn_giant', round: expect.objectContaining({ slimeAction: 'melee' }) });
        if (r.outcome !== 'continue') break;
        expect(r.activity.round).toBeGreaterThan(1);
      }
      expect(['win', 'dead', 'fled', 'raid_over']).toContain(r.outcome);
      if (r.outcome === 'win') {
        expect(Array.isArray(r.loot)).toBe(true);
        expect((await reserves.getBoss(database, boss.id)).defeated_at).not.toBeNull();
      }
      w = (await get('/api/work')).body;
      expect(w.fight).toBeNull();
      expect((await post('fight_turn', { action: 'block' })).body.key).toBe('fight.error_not_fighting');
      await freeSlime();
    });

    test('охота: нашёл зверя — бой, не нашёл — поиск положенное время; ответ как сообщение бота', async () => {
      const w = (await get('/api/work')).body;
      expect(w.monsters.length).toBeGreaterThan(0);
      expect(w.actions.find((a) => a.name === 'hunt')).toEqual({ name: 'hunt', monsters: w.monsters });
      const r = (await post('hunt')).body.result;
      const after = (await get('/api/work')).body;
      if (r.found) {
        expect(r).toMatchObject({ outcome: 'start', activity: { round: 1 } });
        expect(after.fight).toMatchObject({ monster: r.monster, round: 1 });
      } else {
        expect(r).toMatchObject({ found: false, outcome: 'start', minutes: expect.any(Number) });
        expect(after.slime.activity).toMatchObject({ type: 'hunt_search' });
      }
      expect((await post('hunt')).body).toEqual({ error: 'busy', key: 'fight.error_busy' });
      await freeSlime();
    });

    test('книги: «Грамотность» по первой вехе, написать книгу — занятие, книга в сумке — прочесть/переписать, ошибки занятий', async () => {
      await items.saveSkill(database, slime.id, 'foraging', { practice: MILESTONES[0], manual_successes: 5, mastered_at: new Date() }, new Date());
      let p = (await get('/api/profile')).body;
      expect(p.books).toMatchObject({ literate: false, literacyReady: true, books: [], writable: [{ skill: 'foraging', milestone: 0 }], milestones: MILESTONES, cost: { write: { papyrus: 3 }, copy: { papyrus: 1 } } });
      expect(p.actions.filter((a) => a.name.startsWith('book_'))).toEqual([{ name: 'book_literacy' }]);
      expect((await post('book_write', { skill: 'foraging', milestone: 0 })).body).toMatchObject({ error: 'need_literacy' });
      expect((await post('book_literacy')).body.result).toEqual({ literate: true });
      expect((await post('book_literacy')).body.result).toEqual({ literate: true }); // повтор — без изменений
      p = (await get('/api/profile')).body;
      expect(p.books.literate).toBe(true);
      expect(p.actions.find((a) => a.name === 'book_write')).toEqual({ name: 'book_write', skill: 'foraging', milestone: 0 });

      expect((await post('book_write', { skill: 'foraging', milestone: 0 })).body).toMatchObject({ error: 'no_inputs', missing: ['papyrus'] });
      expect((await post('book_write', { skill: 'foraging', milestone: 9 })).status).toBe(400);
      expect((await post('book_write', { skill: 'foraging', milestone: 3 })).body.error).toBe('book_too_high');
      await items.addToInventory(database, slime.id, { typeKey: 'papyrus', quantity: 3, quality: 3 });
      expect((await post('book_write', { skill: 'foraging', milestone: 0 })).status).toBe(200);
      expect((await get('/api/slime')).body.slime.activity).toMatchObject({ type: 'book', textKey: 'slime.book_write' });
      expect((await get('/api/profile')).body.actions.map((a) => a.name)).not.toContain('book_write'); // занят
      expect((await post('stop')).body.result).toEqual({ stopped: true });

      const bookId = await bookService.addBook(database, slime.id, { skill: 'foraging', milestone: 0, author: 'Автор' });
      p = (await get('/api/profile')).body;
      expect(p.books.books).toEqual([{ id: Number(bookId), skill: 'foraging', milestone: 0, author: 'Автор', copyist: null }]);
      expect(p.actions.filter((a) => a.name === 'book_read' || a.name === 'book_copy')).toEqual([
        { name: 'book_read', id: Number(bookId), skill: 'foraging', milestone: 0 }, { name: 'book_copy', id: Number(bookId), skill: 'foraging', milestone: 0 }
      ]);
      // Читать — только в убежище: есть шалаш на клетке (блок «род») — чтение началось, иначе — ошибка занятия.
      const read = await post('book_read', { id: Number(bookId) });
      if (read.status === 200) {
        expect((await get('/api/slime')).body.slime.activity).toMatchObject({ type: 'book', textKey: 'slime.book_read' });
        expect((await post('stop')).body.result).toEqual({ stopped: true });
      } else expect(read.body.error).toBe('read_in_shelter');
      expect((await post('book_copy', { id: 999999 })).body.error).toBe('no_book');
      await database.query('DELETE FROM items WHERE id = $1', [bookId]);
    });

    test('вдохновение: запас рода → активировать, автопродление; взгляд закрывает шаг пути', async () => {
      await inspirationRepo.addStock(database, house.id, 'inspiration_1d', 2);
      await database.query('UPDATE slimes SET auto_renew = false WHERE id = $1', [slime.id]);
      let p = (await get('/api/profile')).body;
      expect(p.inspiration).toMatchObject({ testMode: true, active: true, autoRenew: false, stock: [{ typeKey: 'inspiration_1d', quantity: 2, days: 1 }] });
      expect(p.inspiration.items.map((i) => i.typeKey)).toEqual(['inspiration_30d', 'inspiration_7d', 'inspiration_1d']);
      expect(p.actions.filter((a) => a.name.startsWith('inspiration_'))).toEqual([
        { name: 'inspiration_activate', typeKey: 'inspiration_1d', quantity: 2, days: 1 }, { name: 'inspiration_auto', on: true }
      ]);
      expect((await post('inspiration_activate', { typeKey: 'inspiration_7d' })).body).toEqual({ error: 'no_item', key: 'inspiration.error_no_item' });
      expect((await post('inspiration_activate', { typeKey: 'nope' })).status).toBe(400);
      const act = (await post('inspiration_activate', { typeKey: 'inspiration_1d' })).body.result;
      expect(new Date(act.until).getTime()).toBeGreaterThan(Date.now());
      expect((await post('inspiration_auto', { on: true })).body.result).toEqual({ autoRenew: true });
      p = (await get('/api/profile')).body;
      expect(p.inspiration).toMatchObject({ autoRenew: true, source: 'item', stock: [{ typeKey: 'inspiration_1d', quantity: 1 }] });
      expect(p.actions.find((a) => a.name === 'inspiration_auto')).toEqual({ name: 'inspiration_auto', on: false });

      // Путь на шаге «вдохновение»: заглянул на сайте — шаг закрыт, следующий — АФК.
      await database.query("UPDATE users SET tutorial = $2 WHERE user_id = $1", [USER, JSON.stringify({ steps: Object.fromEntries(['name', 'gather', 'eat', 'master', 'scenario'].map((k) => [k, '2026-01-01T00:00:00Z'])) })]);
      expect((await get('/api/profile')).body.tutorial).toMatchObject({ step: 'inspiration', section: 'inspiration' });
      expect((await post('inspiration_seen')).body.result).toEqual({ done: true });
      expect((await get('/api/profile')).body.tutorial.step).toBe('afk');
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [USER]);
    });

    test('уведомления: частота (сводка переставлена), категория, тихие часы, пояс; сводка по запросу; режим для незрячих — карта текстом', async () => {
      let p = (await get('/api/profile')).body;
      expect(p.notify).toMatchObject({ digestPerDay: 2, options: [4, 2, 1, 0], dnd: { enabled: false, start: 23, end: 8 }, tzOffset: 0, tzLimit: { min: -720, max: 840 } });
      expect(p.notify.categories).toEqual(['death', 'afk', 'mastery', 'results'].map((key) => ({ key, on: true })));
      expect(p.notify.localTime).toMatch(/^\d\d:\d\d$/);
      expect((await post('notify_freq', { n: 3 })).status).toBe(400);
      expect((await post('notify_freq', { n: 4 })).body.result.settings.digestPerDay).toBe(4);
      const { rows: digests } = await database.query("SELECT 1 FROM scheduled_events WHERE type = 'house.digest' AND status = 'pending' AND (payload->>'userId')::bigint = $1", [USER]);
      expect(digests).toHaveLength(1);
      expect((await post('notify_category', { category: 'afk', on: false })).status).toBe(200);
      expect((await post('notify_category', { category: 'nope', on: false })).status).toBe(400);
      expect((await post('notify_dnd', { enabled: true })).status).toBe(200);
      expect((await post('notify_dnd_hours', { start: 22, end: 7 })).status).toBe(200);
      expect((await post('notify_dnd_hours', { start: 25, end: 7 })).status).toBe(400);
      expect((await post('notify_tz', { offset: 125 })).status).toBe(400);
      expect((await post('notify_tz', { offset: 180 })).body.result.offset).toBe(180);
      p = (await get('/api/profile')).body;
      expect(p.notify).toMatchObject({ digestPerDay: 4, dnd: { enabled: true, start: 22, end: 7 }, tzOffset: 180 });
      expect(p.notify.categories.find((c) => c.key === 'afk').on).toBe(false);
      expect(p.actions.find((a) => a.name === 'notify_dnd_hours')).toEqual({ name: 'notify_dnd_hours', start: 22, end: 7 });
      expect(p.actions.filter((a) => a.name === 'notify_tz').map((a) => a.offset)).toEqual([120, 240]);

      const digest = (await post('digest_now')).body.result;
      expect(digest === null || typeof digest.text === 'string' || digest.text === null).toBe(true);

      expect((await get('/api/me')).body.accessible).toBe(false);
      expect((await get('/api/map')).body.description).toBeNull();
      expect((await post('accessible', { on: true })).body.result).toEqual({ accessible: true });
      expect((await get('/api/me')).body.accessible).toBe(true);
      const map = (await get('/api/map?lang=en')).body;
      expect(map.description.length).toBeGreaterThan(3);
      expect(map.description[0]).toContain('Around you');
      expect((await get('/api/profile')).body.actions.at(-1)).toEqual({ name: 'accessible', on: false });
      expect((await post('accessible', { on: false })).body.result).toEqual({ accessible: false });
      expect((await post('accessible', { on: 'yes' })).status).toBe(400);
    });

    test('лента: уведомления игрока из очереди с текстом на языке; справочник: разделы бота с числами', async () => {
      await database.transaction((db) => events.enqueueMessage(db, { chatId: USER, payload: { key: 'slime.renamed', params: { name: 'Веб Слайм' } } }));
      const feed = (await get('/api/feed?lang=ru&limit=5')).body;
      expect(feed.lang).toBe('ru');
      expect(feed.messages.length).toBeGreaterThan(0);
      expect(feed.messages.length).toBeLessThanOrEqual(5);
      expect(feed.messages[0]).toMatchObject({ kind: 'text', status: 'pending', slimeId: null });
      expect(feed.messages[0].text).toContain('Веб Слайм');
      expect((await get('/api/feed')).body.lang).toBe('en'); // язык игрока
      const guide = (await get('/api/guide?lang=en')).body;
      expect(guide.sections.map((s) => s.key)).toEqual(Object.keys(SECTIONS));
      for (const s of guide.sections) expect(s.text).not.toMatch(/\{\{/);
      expect((await get('/api/guide?lang=xx')).body.lang).toBe('ru');
    });
  });

  // ── Веб-клиент v2, этап A: карта мира кусками с туманом войны (GDD §15.6) ──
  describe('карта мира v2', () => {
    const get = (path) => request(app).get(path).set('Cookie', cookie());
    let far;
    let near;
    let farBuilding;

    beforeAll(async () => {
      const s = await players.getSlime(database, slime.id);
      // Чужой слайм рядом (в поле зрения) и далеко (в тумане); чужая постройка в тумане.
      near = (await ensurePlayer(database, { userId: USER + 21, firstName: 'Рядом', language: 'ru' })).slime;
      far = (await ensurePlayer(database, { userId: USER + 22, firstName: 'Далеко', language: 'ru' })).slime;
      const farCell = (await database.query('SELECT q, r, territory_id FROM cells WHERE (abs(q - $1) + abs(r - $2) + abs(q + r - $1 - $2)) / 2 = 6 AND terrain NOT IN (\'sea\', \'river\', \'mountain\') LIMIT 1', [s.q, s.r])).rows[0];
      await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [near.id, s.q, s.r]);
      await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [far.id, farCell.q, farCell.r]);
      farBuilding = Number((await database.query(
        "INSERT INTO buildings (territory_id, q, r, kind, house_id, status, completed_at) VALUES ($1, $2, $3, 'hut', $4, 'active', now()) RETURNING id",
        [farCell.territory_id, farCell.q, farCell.r, far.house_id]
      )).rows[0].id);
    });

    afterAll(async () => {
      await database.query('DELETE FROM buildings WHERE id = $1', [farBuilding]);
    });

    test('кусок вокруг слайма: ландшафт везде, детали — только в радиусе 2 от своих; чужое в тумане не отдаётся', async () => {
      const s = await players.getSlime(database, slime.id);
      const res = await get(`/api/world/chunk?q=${s.q}&r=${s.r}&radius=8`);
      expect(res.status).toBe(200);
      const w = res.body;
      expect(w).toMatchObject({ center: { q: s.q, r: s.r }, radius: 8, visionRadius: 2, self: { id: slime.id } });
      expect(w.cells.length).toBeGreaterThan(100);
      const seen = w.cells.filter((c) => c.seen);
      expect(seen.length).toBeGreaterThanOrEqual(19 - 6); // край карты может срезать
      for (const c of w.cells) {
        expect(c.terrain).toBeTruthy();
        if (!c.seen) {
          expect(c.resources).toBeUndefined();
          expect(c.monsters).toBeUndefined();
          expect(Array.isArray(c.habitat)).toBe(true); // ареал — знание справочника (GDD §15.6, K3)
        } else expect(c.habitat).toBeUndefined();
      }
      expect(w.cells.some((c) => c.habitat?.length)).toBe(true);
      const ids = w.slimes.map((x) => x.id);
      expect(ids).toContain(slime.id);
      expect(ids).toContain(near.id);
      expect(ids).not.toContain(far.id);
      expect(w.buildings.map((b) => b.id)).not.toContain(farBuilding);
      expect(w.slimes.find((x) => x.id === near.id)).toMatchObject({ own: false, name: near.name, relation: 'stranger', temperament: null });
      expect(w.slimes.find((x) => x.id === slime.id)).toMatchObject({ relation: 'own', temperament: expect.any(String) });
      expect(Object.keys(w.territories).length).toBeGreaterThan(0);
    });

    test('свой слайм рядом с чужой постройкой — она видна; радиус ограничен; без входа — 401', async () => {
      const b = (await database.query('SELECT q, r FROM buildings WHERE id = $1', [farBuilding])).rows[0];
      const s = await players.getSlime(database, slime.id);
      await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, b.q, b.r]);
      const w = (await get(`/api/world/chunk?q=${b.q}&r=${b.r}&radius=99`)).body;
      expect(w.radius).toBe(12);
      expect(w.buildings.find((x) => x.id === farBuilding)).toMatchObject({ kind: 'hut', own: false, asset: { asset: 'buildings/hut' } });
      expect(w.slimes.map((x) => x.id)).toContain(far.id);
      await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, s.q, s.r]);
      expect((await request(app).get('/api/world/chunk')).status).toBe(401);
      expect((await get('/api/world/chunk?q=x&r=1')).status).toBe(400);
    });

    test('значки внимания: своя стройка без материалов, свободный слайм; путь до клетки — шаги и время, без пути — null', async () => {
      const s = await players.getSlime(database, slime.id);
      await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL, afk = false, fatigue = 0 WHERE id = $1', [slime.id]);
      const cell = (await database.query('SELECT q, r, territory_id FROM cells WHERE q = $1 AND r = $2', [s.q, s.r])).rows[0];
      const site = Number((await database.query(
        "INSERT INTO buildings (territory_id, q, r, kind, house_id, status) VALUES ($1, $2, $3, 'hut', $4, 'site') RETURNING id",
        [cell.territory_id, cell.q, cell.r, house.id]
      )).rows[0].id);
      const w = (await get(`/api/world/chunk?q=${s.q}&r=${s.r}&radius=3`)).body;
      expect(w.buildings.find((b) => b.id === site)).toMatchObject({ status: 'site', attention: ['stalled'] });
      expect(w.slimes.find((x) => x.id === slime.id)).toMatchObject({ attention: ['idle'], route: [] });
      expect(w.slimes.find((x) => x.id === near.id)).toMatchObject({ attention: [] }); // чужой — без значков
      await database.query('DELETE FROM buildings WHERE id = $1', [site]);

      const to = (await database.query(`SELECT q, r FROM cells WHERE terrain IN ('field', 'meadow')
        AND (abs(q - $1) + abs(r - $2) + abs(q + r - $1 - $2)) / 2 = 3 LIMIT 1`, [s.q, s.r])).rows[0];
      const p = (await get(`/api/world/path?q=${to.q}&r=${to.r}`)).body;
      expect(p).toMatchObject({ slimeId: slime.id, to });
      expect(p.path.steps).toBeGreaterThanOrEqual(3);
      expect(p.path.ms).toBeGreaterThan(0);
      expect(p.path.path.at(-1)).toEqual(to);
      const water = (await database.query("SELECT q, r FROM cells WHERE terrain = 'sea' LIMIT 1")).rows[0];
      expect((await get(`/api/world/path?q=${water.q}&r=${water.r}`)).body.path).toBeNull();
      expect((await get(`/api/world/path?q=${s.q}&r=${s.r}`)).body.path).toEqual({ steps: 0, ms: 0, path: [] });
      expect((await get('/api/world/path?q=x&r=1')).status).toBe(400);
    });

    test('широкая сцена живой карты: туман — чужой слайм за полем зрения не рисуется и не считается, клетки помечены fog; сцена бота — без тумана', async () => {
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [USER]);
      const s = await players.getSlime(database, slime.id);
      // Чужой слайм на 3 клетки от своего: в широкой сцене (радиус 4), но вне поля зрения (радиус 2).
      const cell3 = (await database.query(`SELECT q, r FROM cells WHERE terrain IN ('field', 'meadow')
        AND (abs(q - $1) + abs(r - $2) + abs(q + r - $1 - $2)) / 2 = 3 LIMIT 1`, [s.q, s.r])).rows[0];
      const others = (await database.query('SELECT id FROM slimes WHERE house_id = $1 AND id <> $2', [house.id, slime.id])).rows;
      expect(others).toEqual([]); // поле зрения — только от этого слайма
      await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [far.id, cell3.q, cell3.r]);
      const wide = (await get('/api/map?lang=ru&view=wide')).body.scene;
      const t3 = wide.tiles.find((t) => t.q === cell3.q && t.r === cell3.r);
      expect(t3).toMatchObject({ fog: true, slimes: 0, monsters: [], icons: [], boss: null });
      expect(wide.tiles.filter((t) => t.distance <= 2).every((t) => !t.fog)).toBe(true);
      expect(wide.tiles.filter((t) => t.distance >= 3).every((t) => t.fog)).toBe(true);
      const bot = (await get('/api/map?lang=ru')).body.scene;
      expect(bot.tiles.every((t) => !t.fog)).toBe(true);
    });

    test('спрайты: уменьшенный PNG с кэшем по версии; чужой путь — 404; версия — в /api/config', async () => {
      const { spritesVersion } = (await request(app).get('/api/config')).body;
      expect(spritesVersion).toMatch(/^\d+:\d+$/);
      const png = await request(app).get(`/api/sprite/buildings/manor.png?s=64&v=${encodeURIComponent(spritesVersion)}`);
      expect(png.status).toBe(200);
      expect(png.headers['content-type']).toBe('image/png');
      expect(png.headers['cache-control']).toContain('immutable');
      expect((await request(app).get('/api/sprite/buildings/nope.png')).status).toBe(404);
      expect((await request(app).get('/api/sprite/..%2F..%2Fpackage.png')).status).toBe(404);
    });
  });

  // ── Снос постройки с сайта (GDD §3.9.7) ──
  describe('снос постройки', () => {
    const post = (name, body = {}) => request(app).post(`/api/action/${name}`).set('Cookie', cookie()).send(body);
    const get = (path) => request(app).get(path).set('Cookie', cookie());
    const ins = async (kind, cell) => Number((await database.query(
      "INSERT INTO buildings (territory_id, q, r, kind, house_id, status, completed_at, durability) VALUES ($1, $2, $3, $4, $5, 'active', now(), 300) RETURNING id",
      [cell.territory_id, cell.q, cell.r, kind, house.id]
    )).rows[0].id);
    let cells;

    beforeAll(async () => {
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [USER]);
      cells = (await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
        WHERE NOT t.is_starter_zone AND c.terrain IN ('field', 'meadow')
          AND NOT EXISTS (SELECT 1 FROM buildings b WHERE b.q = c.q AND b.r = c.r) ORDER BY c.territory_id DESC LIMIT 3`)).rows;
    });

    test('карточка своей постройки — «Снести» с возвратом; снос: работник уволен с должностью, вещи склада роду; рынок с выручкой — отказ ключом', async () => {
      const tavern = await ins('tavern', cells[0]);
      const other = (await ensurePlayer(database, { userId: USER + 31, firstName: 'Работник', language: 'ru' })).slime;
      const { rows: [job] } = await database.query(
        "INSERT INTO jobs (building_id, house_id, post, min_practice, salary_coin, salary_amount, slime_id) VALUES ($1, $2, 'keeper', 0, 'coin_copper', 1, $3) RETURNING id",
        [tavern, house.id, other.id]
      );
      const card = (await get(`/api/house/building/${tavern}`)).body;
      expect(card.actions.find((a) => a.name === 'demolish')).toEqual({ name: 'demolish', id: tavern, kind: 'tavern', refund: { wood: 25, stone: 15, reed: 10 } });

      const r = (await post('demolish', { id: tavern })).body.result;
      expect(r).toMatchObject({ kind: 'tavern', refund: { wood: 25, stone: 15, reed: 10 }, moved: [] });
      expect((await get(`/api/house/building/${tavern}`)).status).toBe(404);
      expect((await database.query('SELECT 1 FROM jobs WHERE id = $1', [job.id])).rows).toHaveLength(0);
      const { rows: msgs } = await database.query("SELECT payload FROM outbox WHERE chat_id = $1 AND payload->>'key' = 'job.fired'", [USER + 31]);
      expect(msgs).toHaveLength(1);
      expect((await post('demolish', { id: tavern })).body).toEqual({ error: 'not_found', key: 'demolish.error_not_found' });

      const market = await ins('market', cells[1]);
      await database.query("INSERT INTO market_accounts (market_id, house_id, coin, amount) VALUES ($1, $2, 'coin_copper', 3)", [market, house.id]);
      expect((await post('demolish', { id: market })).body).toMatchObject({ error: 'busy_market', key: 'demolish.error_busy_market', revenue: 3 });
      await database.query('DELETE FROM market_accounts WHERE market_id = $1', [market]);
      expect((await post('demolish', { id: market })).status).toBe(200);

      const manor = await ins('manor', cells[2]);
      expect((await get(`/api/house/building/${manor}`)).body.actions.map((a) => a.name)).not.toContain('demolish');
      expect((await post('demolish', { id: manor })).body).toMatchObject({ error: 'protected', key: 'demolish.error_protected' });
      await database.query('DELETE FROM buildings WHERE id = $1', [manor]);
    });
  });

  // ── Веб-клиент v2, этап B: верхняя полоса ──
  describe('верхняя полоса', () => {
    test('/api/hud: род, монеты из сумок, складов и запаса, вдохновение, слаймы n из предела, сезон; без входа — 401', async () => {
      const { NEXT_SLIME } = require('../../src/constants/inspiration');
      const inspirationRepo = require('../../src/repositories/inspiration');
      const before = (await request(app).get('/api/hud').set('Cookie', cookie())).body;
      expect(before).toMatchObject({ house: { id: house.id }, slimes: { max: NEXT_SLIME.maxSlimes }, inspiration: { testMode: true } });
      expect(before.slimes.n).toBeGreaterThanOrEqual(1);
      expect(before.climate).toEqual({ season: expect.any(String), day: expect.any(Number), weather: expect.any(String) });
      const coins = before.coins.coin_copper || 0;
      await items.addToInventory(database, slime.id, { typeKey: 'coin_copper', quantity: 4, quality: 3 });
      await inspirationRepo.addStock(database, house.id, 'coin_copper', 3);
      await inspirationRepo.addStock(database, house.id, 'inspiration_7d', 2);
      const after = (await request(app).get('/api/hud').set('Cookie', cookie())).body;
      expect(after.coins.coin_copper).toBe(coins + 7);
      expect(after.inspiration.items).toBe(before.inspiration.items + 2);
      expect(after.inspiration.days).toBe(before.inspiration.days + 14);
      expect((await request(app).get('/api/hud')).status).toBe(401);
    });
  });

  // ── Веб-клиент v2, этап D: режим стройки ──
  describe('режим стройки', () => {
    const get = (path) => request(app).get(path).set('Cookie', cookie());
    const post = (name, body = {}) => request(app).post(`/api/action/${name}`).set('Cookie', cookie()).send(body);

    test('каталог; клетки для шалаша — те же правила, что закладка; клетка слайма — here; заложить на ней', async () => {
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [USER]);
      await database.query("UPDATE slimes SET activity = NULL, activity_event_id = NULL, afk = false, fatigue = 0 WHERE id = $1", [slime.id]);
      await database.query("UPDATE buildings SET status = 'cancelled' WHERE kind = 'hut' AND house_id = $1 AND status NOT IN ('ruined', 'cancelled')", [house.id]);
      const cat = (await get('/api/world/build')).body;
      expect(cat).toMatchObject({ locked: null, kind: null, cells: [] });
      expect(cat.kinds.map((k) => k.kind)).toEqual(expect.arrayContaining(['manor', 'hut', 'quarry']));
      // На переработке (GDD §3.9.4, 2026-12-14): нет в каталоге, выбор — «unknown».
      expect(cat.kinds.map((k) => k.kind)).not.toContain('storage');
      expect((await get('/api/world/build?kind=tannery')).body.reasons).toEqual({ unknown: 1 });

      const s = await players.getSlime(database, slime.id);
      const hut = (await get(`/api/world/build?kind=hut&q=${s.q}&r=${s.r}`)).body;
      expect(hut).toMatchObject({ kind: 'hut', radius: 6, slime: { id: slime.id, q: s.q, r: s.r } });
      const here = hut.cells.find((c) => c.here);
      expect(here).toMatchObject({ q: s.q, r: s.r, steps: 0, quarter: false });
      expect(hut.cells.every((c) => typeof c.steps === 'number')).toBe(true);
      // Чужая клетка с владельцем — не подсвечена: проверка та же, что у закладки.
      const storage = (await get(`/api/world/build?kind=storage&q=${s.q}&r=${s.r}`)).body;
      expect(storage.cells).toEqual([]); // своей земли нет

      expect((await post('site_new', { kind: 'hut' })).status).toBe(200);
      const after = (await get(`/api/world/build?kind=hut&q=${s.q}&r=${s.r}`)).body;
      expect(after.cells.find((c) => c.here)).toBeUndefined();
      expect(after.reasons.hut_here).toBe(1);
      await database.query("UPDATE buildings SET status = 'cancelled' WHERE kind = 'hut' AND house_id = $1 AND status NOT IN ('ruined', 'cancelled')", [house.id]);
      expect((await get('/api/world/build?kind=../x')).status).toBe(400);
      expect((await get('/api/world/build?kind=tannery')).body).toMatchObject({ kind: null, reasons: { unknown: 1 } });
    });

    test('путь новичка не пройден — каталог закрыт', async () => {
      await database.query("UPDATE users SET tutorial = '{}'::jsonb WHERE user_id = $1", [USER]);
      expect((await get('/api/world/build')).body).toMatchObject({ locked: { step: 'name' }, kinds: [] });
      await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [USER]);
    });
  });
});
