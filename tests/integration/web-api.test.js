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
    });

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
      expect(club).toMatchObject({ kind: 'gear', durability: 20, durMax: 40, repair: { material: 'wood', cost: 2 } });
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

    test('надеть и снять — мгновенно; починка — занятие; еда — съедена и слот занят', async () => {
      const inv = (await get('/api/items')).body;
      const club = inv.inventory.find((i) => i.typeKey === 'club');
      const eq = await post('equip', { itemId: club.id });
      expect(eq.body).toEqual({ ok: true, result: { slot: 'weapon' } });
      expect((await items.listEquipped(database, slime.id)).map((i) => i.type_key)).toEqual(['club']);
      expect((await get('/api/work')).body.gear).toEqual([{ id: club.id, typeKey: 'club', slot: 'weapon', durability: 20, durMax: 40 }]);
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
      expect((await get('/api/slime')).body.actions).toEqual([{ name: 'stop' }]);
      await post('stop');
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
      expect(b.body).toMatchObject({ biome: { ru: expect.any(String) }, where: { territory: { ru: expect.any(String) } }, realms: [], afkRoutes: [] });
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
      expect(m.reactions).toEqual({ hpLow: 70, toolBroken: 'skip', attacked: 'flee', badFood: 'no_bad' });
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
});
