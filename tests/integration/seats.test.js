// Интеграция: замок, цитадель, дворец и выкуп ничьей земли (GDD §3.9.3a). Нужна DATABASE_URL_TEST.

const fs = require('fs');
const path = require('path');
const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { ensurePlayer } = require('../../src/services/playerService');
const { registerRealmHandlers } = require('../../src/handlers/realm-handlers');
const { registerBuildingHandlers } = require('../../src/handlers/building-handlers');
const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
const realmRepo = require('../../src/repositories/realm');
const { realmView } = require('../../src/views/realmView');
const { buildingView, houseView } = require('../../src/views/houseView');
const landService = require('../../src/services/landService');
const seats = require('../../src/services/seatService');
const treasury = require('../../src/repositories/treasury');
const players = require('../../src/repositories/players');
const land = require('../../src/repositories/land');
const world = require('../../src/repositories/world');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const COIN = 'coin_copper';
const HOUR = 3600000;

describeDb('замок и выкуп земель (PostgreSQL)', () => {
  let lands; // территории одного района вне стартовой зоны
  let unit;
  let p;
  let manor;
  let nextUser = 88000;
  const tx = (fn) => database.transaction(fn);
  const T0 = new Date('2026-12-26T09:00:00Z');
  const FEED_ENV = ['WORLD_FEED_CHAT_ID', 'BOT_ENV'];
  const prevEnv = {};

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
  });
  beforeEach(async () => {
    for (const k of FEED_ENV) prevEnv[k] = process.env[k];
    delete process.env.BOT_ENV;
    process.env.WORLD_FEED_CHAT_ID = '@AFKSlime';
    await database.query(`TRUNCATE items, titles, realm_invites, outbox, journal_entries, buildings, slimes, houses, scheduled_events, cells,
      territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await tx((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    ({ rows: lands } = await database.query(`SELECT id, district_id FROM territories WHERE NOT is_starter_zone AND district_id =
      (SELECT district_id FROM territories WHERE NOT is_starter_zone GROUP BY district_id HAVING count(*) >= 5 ORDER BY district_id LIMIT 1) ORDER BY id`));
    ({ rows: [unit] } = await database.query('SELECT d.region_id, r.biome_id FROM districts d JOIN regions r ON r.id = d.region_id WHERE d.id = $1', [lands[0].district_id]));
    p = await player(1000);
    for (const t of lands.slice(0, Math.floor(lands.length / 2) + 1)) await tx((db) => land.setOwner(db, t.id, p.houseId, T0));
    manor = await build(p.houseId, lands[0].id, 'manor');
    await stand(p, manor);
  }, 60000);
  afterEach(() => {
    for (const k of FEED_ENV) if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  });
  afterAll(() => database.close());

  async function player(coins = 0) {
    const userId = ++nextUser;
    const { slime, house, user } = await ensurePlayer(database, { userId, firstName: 'T', language: 'ru' });
    await database.query("UPDATE users SET tutorial = jsonb_build_object('skipped', now()) WHERE user_id = $1", [userId]);
    await treasury.add(database, house.id, COIN, coins);
    return { userId, user, house, slimeId: slime.id, houseId: house.id, have: () => treasury.count(database, house.id, COIN), slime: () => players.getSlime(database, slime.id) };
  }
  const cellOf = async (territoryId, nth = 0) => (await database.query('SELECT q, r FROM cells WHERE territory_id = $1 ORDER BY q, r LIMIT 1 OFFSET $2', [territoryId, nth])).rows[0];
  async function build(houseId, territoryId, kind, status = 'active', nth = 0) {
    const c = await cellOf(territoryId, nth);
    const { rows: [b] } = await database.query('INSERT INTO buildings (territory_id, q, r, kind, house_id, status, durability) VALUES ($1, $2, $3, $4, $5, $6, 400) RETURNING *', [territoryId, c.q, c.r, kind, houseId, status]);
    return b;
  }
  const stand = (who, b) => database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [who.slimeId, b.q, b.r]);
  const title = (kind, id, houseId = p.houseId) => database.query('INSERT INTO titles (kind, unit_id, house_id) VALUES ($1, $2, $3) ON CONFLICT (kind, unit_id) DO UPDATE SET house_id = EXCLUDED.house_id', [kind, id, houseId]);
  const start = async (id = manor.id) => tx(async (db) => seats.startUpgrade(db, await players.getSlime(db, p.slimeId), id));
  const finish = (site) => tx((db) => landService.completeBuilding(db, site, T0));
  const setLevel = (level) => database.query('UPDATE buildings SET state = state || $2 WHERE id = $1', [manor.id, JSON.stringify({ level })]);
  const buy = (id, now = T0, who = p) => tx((db) => seats.buyLand(db, who.houseId, id, now));
  const terr = async (id) => (await database.query('SELECT * FROM territories WHERE id = $1', [id])).rows[0];

  test('ступени по порядку: титул каждой, стройка, прочность, усадьба остаётся усадьбой', async () => {
    await expect(start()).resolves.toMatchObject({ kind: 'castle', upgrade_of: manor.id, status: 'site' }); // графство — от контроля земли
    await expect(start()).rejects.toMatchObject({ code: 'upgrading' });
    const { rows: [site] } = await database.query("SELECT * FROM buildings WHERE kind = 'castle'");
    const before = (await land.getBuilding(database, manor.id)).durability;
    await finish(site);
    let b = await land.getBuilding(database, manor.id);
    expect(b).toMatchObject({ kind: 'manor', status: 'active', state: { level: 2 }, durability: before + 1000 - require('../../src/constants/buildings').BUILDINGS.manor.durability });
    expect((await land.getBuilding(database, site.id)).status).toBe('cancelled');
    const { rows: [msg] } = await database.query("SELECT payload FROM outbox WHERE payload->>'key' = 'seat.done'");
    expect(msg.payload.keys.kind).toBe('building.castle');

    await expect(start()).rejects.toMatchObject({ code: 'need_title', details: { title: 'duchy' } });
    await title('duchy', unit.region_id);
    await finish(await start());
    await expect(start()).rejects.toMatchObject({ code: 'need_title', details: { title: 'kingdom' } });
    await title('kingdom', unit.biome_id);
    await finish(await start());
    await expect(start()).rejects.toMatchObject({ code: 'max' });
    b = await land.getBuilding(database, manor.id);
    expect(b.state.level).toBe(4);
  });

  test('отказы: не у усадьбы, чужой, запустение, второй замок', async () => {
    const other = await build(p.houseId, lands[1].id, 'manor');
    await expect(start(other.id)).rejects.toMatchObject({ code: 'not_here' });
    const stranger = await player();
    await stand(stranger, manor);
    await expect(tx(async (db) => seats.startUpgrade(db, await players.getSlime(db, stranger.slimeId), manor.id))).rejects.toMatchObject({ code: 'not_owner' });
    await database.query("UPDATE buildings SET status = 'neglected' WHERE id = $1", [manor.id]);
    await expect(start()).rejects.toMatchObject({ code: 'no_manor' });
    await database.query("UPDATE buildings SET status = 'active' WHERE id = $1", [manor.id]);
    await start();
    await stand(p, other);
    await expect(start(other.id)).rejects.toMatchObject({ code: 'other_seat' });
  });

  test('выкуп: только в своих границах, раз в день, 100 монет, летопись; земля своя насовсем без усадьбы', async () => {
    const free = lands[lands.length - 1];
    await expect(buy(free.id)).rejects.toMatchObject({ code: 'no_seat' });
    await setLevel(2);
    await tx((db) => seats.buyoutOf(db, p.houseId, T0)); // читается и до первой покупки
    const { rows: [far] } = await database.query('SELECT id FROM territories WHERE NOT is_starter_zone AND district_id <> $1 AND owner_house_id IS NULL LIMIT 1', [lands[0].district_id]);
    await expect(buy(far.id)).rejects.toMatchObject({ code: 'not_available' });
    await expect(buy(lands[0].id)).rejects.toMatchObject({ code: 'not_available' }); // уже своя

    const before = await p.have();
    expect(await buy(free.id)).toMatchObject({ territoryId: Number(free.id), price: 100 });
    expect(before - await p.have()).toBe(100);
    expect(await terr(free.id)).toMatchObject({ owner_house_id: p.houseId, hold_until: null });
    const { rows: feed } = await database.query("SELECT payload FROM outbox WHERE kind = 'feed' AND payload->>'key' = 'feed.land_bought'");
    expect(feed.map((f) => f.payload.lang).sort()).toEqual(['en', 'ru']);

    await expect(buy(far.id)).rejects.toMatchObject({ code: 'bought_today' });
    const view = await tx((db) => seats.buyoutOf(db, p.houseId, T0));
    expect(view.nextAt.toISOString()).toBe('2026-12-26T21:00:00.000Z');
    expect((await tx((db) => seats.buyoutOf(db, p.houseId, view.nextAt))).nextAt).toBeNull();

    // Другая постройка на выкупленной земле не мешает, земля остаётся своей.
    await finish(await build(p.houseId, free.id, 'smithy', 'site'));
    expect(await terr(free.id)).toMatchObject({ owner_house_id: p.houseId, hold_until: null });
  });

  test('без усадьбы выкупленная земля своя и через 3 дня; военное закрепление по-прежнему снимает любая постройка', async () => {
    await setLevel(2);
    const free = lands[lands.length - 1];
    await buy(free.id);
    await tx((db) => landService.checkLand(db, new Date(T0.getTime() + 73 * HOUR)));
    expect((await terr(free.id)).owner_house_id).toBe(p.houseId);
    // Регрессия: захват войной без постройки за срок — земля ничья.
    await database.query('UPDATE territories SET hold_until = $2 WHERE id = $1', [lands[2].id, new Date(T0.getTime() + HOUR)]);
    await tx((db) => landService.checkLand(db, new Date(T0.getTime() + 2 * HOUR)));
    expect((await terr(lands[2].id)).owner_house_id).toBeNull();

    await database.query('UPDATE territories SET hold_until = $2 WHERE id = $1', [lands[1].id, new Date(T0.getTime() + HOUR)]);
    await finish(await build(p.houseId, lands[1].id, 'smithy', 'site'));
    expect((await terr(lands[1].id)).hold_until).toBeNull();
  });

  test('миграция: уже выкупленная земля на закреплении — своя без усадьбы, военное закрепление не трогается', async () => {
    const [bought, captured] = [lands[1], lands[2]];
    const until = new Date(T0.getTime() + HOUR);
    await database.query('UPDATE territories SET hold_until = $2 WHERE id = ANY($1::int[])', [[bought.id, captured.id], until]);
    await database.query(
      "INSERT INTO land_purchases (house_id, territory_id, day, coin, price, hold_until, bought_at) VALUES ($1, $2, '2026-12-26', 'coin_copper', 100, $3, $4)",
      [p.houseId, bought.id, until, T0]
    );
    await database.query(fs.readFileSync(path.join(__dirname, '../../sql/migrations/0069_land_purchase_no_hold.sql'), 'utf8'));
    expect((await terr(bought.id)).hold_until).toBeNull();
    expect((await terr(captured.id)).hold_until).not.toBeNull();
    await tx((db) => landService.checkLand(db, new Date(T0.getTime() + 2 * HOUR)));
    expect((await terr(bought.id)).owner_house_id).toBe(p.houseId);
    expect((await terr(captured.id)).owner_house_id).toBeNull();
  });

  test('двойное нажатие — одна покупка; без денег — отказ; запустение и чужая стройка усадьбы', async () => {
    await setLevel(4);
    await title('kingdom', unit.biome_id);
    const [a, b] = (await tx((db) => seats.buyoutOf(db, p.houseId, T0))).lands;
    const rival = await player();
    await build(rival.houseId, b.id, 'manor', 'site');
    await expect(buy(b.id)).rejects.toMatchObject({ code: 'not_available' });
    const have = await p.have();
    const res = await Promise.allSettled([buy(a.id), buy(a.id)]);
    expect(res.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(have - await p.have()).toBe(100);
    await tx((db) => treasury.take(db, p.houseId, COIN, have - 100 - 99));
    await title('kingdom', unit.biome_id); // покупка пересчитала титулы: королевства у рода на самом деле нет
    const next = new Date(T0.getTime() + 24 * HOUR);
    const c = (await tx((db) => seats.buyoutOf(db, p.houseId, next))).lands[0];
    await expect(buy(c.id, next)).rejects.toMatchObject({ code: 'no_money', details: { n: 100 } });
    await database.query("UPDATE buildings SET status = 'neglected' WHERE id = $1", [manor.id]);
    await expect(buy(c.id, next)).rejects.toMatchObject({ code: 'no_seat' });
  });

  test('разрушенная усадьба отменяет стройку замка', async () => {
    const site = await start();
    await tx((db) => seats.dropUpgrade(db, manor.id, T0));
    expect((await land.getBuilding(database, site.id)).status).toBe('cancelled');
  });

  test('бот и сайт: карточка усадьбы, список земель, вопрос, покупка; на своей земле без усадьбы её можно заложить', async () => {
    const bot = createFakeBot();
    registerRealmHandlers(bot, { database });
    registerBuildingHandlers(bot, { database });
    const press = async (data) => { const ctx = createCtx(p.userId); await bot.sendCallback(ctx, data); return ctx.out.edits.at(-1) || ctx.out.replies.at(-1); };
    const me = { user: await players.getUser(database, p.userId), house: p.house };
    const bv = await buildingView(database, me, p.slimeId, manor.id);
    expect(bv).toMatchObject({ look: 'manor', seat: { kind: 'castle', blocked: null } });
    expect(bv.actions.map((x) => x.name)).toContain('seat_upgrade');
    await setLevel(2);
    expect(await buildingView(database, me, p.slimeId, manor.id)).toMatchObject({ look: 'castle', durability: { max: 1000 } });

    const rv = await realmView(database, me, p.slimeId);
    expect(rv.realm.buyout).toMatchObject({ active: true, price: 100, seat: { kind: 'castle' } });
    const target = rv.realm.buyout.lands[0];
    expect(rv.actions).toContainEqual({ name: 'land_buy', id: target.id });
    expect(buttons((await press('rl:o')).extra)).toContain('rl:by:0');
    const rules = await press('rl:by:0');
    expect(buttons(rules.extra)).toContain(`rl:bq:${target.id}`);
    expect(rules.text).toContain('строить на ней усадьбу не нужно');
    const confirm = await press(`rl:bq:${target.id}`);
    expect(buttons(confirm.extra)).toContain(`rl:bk:${target.id}`);
    expect(confirm.text).not.toMatch(/достроить|\{\{/);
    const bought = await press(`rl:bk:${target.id}`);
    expect(bought.text).toContain('теперь твоя насовсем');
    expect(await terr(target.id)).toMatchObject({ owner_house_id: p.houseId, hold_until: null });

    await stand(p, await cellOf(target.id));
    const hv = await houseView(database, me, p.slimeId);
    expect(hv.land.can.manor).toBe(true);
  });
  test('/admin_castle: граф с замком и ничьей землёй района, 100 медных, выкуп снова доступен; повтор; нет земли; не админу — тишина', async () => {
    const bot = createFakeBot();
    registerAdminHandlers(bot, { database });
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = String(p.userId);
    try {
      // Род держит только территорию усадьбы — не граф.
      await database.query('UPDATE territories SET owner_house_id = NULL WHERE owner_house_id = $1 AND id <> $2', [p.houseId, lands[0].id]);
      await tx((db) => realmRepo.recomputeTitles(db));
      await treasury.take(database, p.houseId, COIN, await p.have());
      const all = (await database.query('SELECT count(*)::int AS n FROM territories WHERE district_id = $1 AND NOT is_starter_zone', [lands[0].district_id])).rows[0].n;
      const admin = createCtx(p.userId);
      admin.match = 'x';
      await bot.sendCommand(admin, 'admin_castle');
      expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_castle');
      admin.match = '';
      await bot.sendCommand(admin, 'admin_castle');
      const granted = Math.floor(all / 2);
      expect(admin.out.replies.pop().text).toContain(`граф района «`);
      const mine = (await database.query('SELECT count(*)::int AS n FROM territories WHERE owner_house_id = $1', [p.houseId])).rows[0].n;
      expect(mine).toBe(granted + 1);
      expect(mine * 2).toBeGreaterThan(all);
      expect((await land.getBuilding(database, manor.id)).state.level).toBe(2);
      expect(await p.have()).toBe(100);
      const view = await tx((db) => seats.buyoutOf(db, p.houseId, new Date()));
      expect(view).toMatchObject({ active: true, nextAt: null });
      expect(view.lands.length).toBe(all - mine);
      await buy(view.lands[0].id, new Date());

      // Повтор: земля не добавляется, замок тот же, казна снова 100, сегодняшний выкуп снят.
      await bot.sendCommand(admin, 'admin_castle');
      expect(admin.out.replies.pop().text).toContain('добавлено территорий: 0');
      expect(await p.have()).toBe(100);
      expect((await tx((db) => seats.buyoutOf(db, p.houseId, new Date()))).nextAt).toBeNull();
      expect((await land.getBuilding(database, manor.id)).state.level).toBe(2);

      // Остальная ничья земля района — у другого рода: графом не стать.
      const rival = await player();
      await database.query('UPDATE territories SET owner_house_id = $1 WHERE district_id = $2 AND NOT is_starter_zone AND owner_house_id IS DISTINCT FROM $3', [rival.houseId, lands[0].district_id, p.houseId]);
      await database.query('UPDATE territories SET owner_house_id = $1 WHERE owner_house_id = $2 AND id <> $3', [rival.houseId, p.houseId, lands[0].id]);
      await bot.sendCommand(admin, 'admin_castle');
      expect(admin.out.replies.pop().text).toContain('не хватает ничьей земли');

      const stranger = createCtx(rival.userId);
      stranger.match = '';
      await bot.sendCommand(stranger, 'admin_castle');
      expect(stranger.out.replies).toHaveLength(0);
    } finally {
      if (prevAdmins === undefined) delete process.env.ADMIN_IDS; else process.env.ADMIN_IDS = prevAdmins;
    }
  });
});
