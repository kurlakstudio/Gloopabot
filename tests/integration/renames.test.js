// Интеграция: переименования за монеты казны — слайм, род, владения по титулу (GDD §4.2, §3.8.3).
// Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld, updateNames } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { ensurePlayer } = require('../../src/services/playerService');
const { registerRealmHandlers } = require('../../src/handlers/realm-handlers');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { realmView } = require('../../src/views/realmView');
const renames = require('../../src/services/renameService');
const houseService = require('../../src/services/houseService');
const treasury = require('../../src/repositories/treasury');
const players = require('../../src/repositories/players');
const land = require('../../src/repositories/land');
const world = require('../../src/repositories/world');
const { renderFeed } = require('../../src/worker/sender');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const COIN = 'coin_copper';

describeDb('переименования за монеты (PostgreSQL)', () => {
  let district;
  let nextUser = 77000;
  const FEED_ENV = ['WORLD_FEED_CHAT_ID', 'BOT_ENV'];
  const prevEnv = {};
  const tx = (fn) => database.transaction(fn);

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, titles, realm_invites, outbox, journal_entries, buildings, slimes, houses, scheduled_events, cells,
      territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await tx((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    ({ rows: district } = await database.query(`SELECT id, district_id FROM territories WHERE NOT is_starter_zone AND district_id =
      (SELECT district_id FROM territories WHERE NOT is_starter_zone GROUP BY district_id HAVING count(*) >= 5 ORDER BY district_id LIMIT 1) ORDER BY id`));
  });
  // Летопись включена: переименования владений публикуются (GDD §8.2.3).
  beforeEach(async () => {
    for (const k of FEED_ENV) prevEnv[k] = process.env[k];
    delete process.env.BOT_ENV;
    process.env.WORLD_FEED_CHAT_ID = '@AFKSlime';
    await database.query('DELETE FROM outbox');
  });
  afterEach(() => {
    for (const k of FEED_ENV) if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  });
  afterAll(() => database.close());

  const renamedFeed = async () => (await database.query("SELECT payload FROM outbox WHERE kind = 'feed' AND payload->>'key' = 'feed.land_renamed' ORDER BY id")).rows.map((r) => r.payload);

  async function player(coins = 0) {
    const userId = ++nextUser;
    const { slime, house, user } = await ensurePlayer(database, { userId, firstName: 'T', language: 'ru' });
    await treasury.add(database, house.id, COIN, coins);
    return { userId, user, house, slimeId: slime.id, houseId: house.id, have: () => treasury.count(database, house.id, COIN) };
  }
  const slimeName = async (p) => (await players.getSlime(database, p.slimeId)).name;

  test('слайм: первое имя бесплатно, дальше 5; то же имя — даром; занятое, плохое и без денег — ничего не меняется', async () => {
    const p = await player(7);
    const other = await player();
    const rename = (name) => tx((db) => renames.renameSlime(db, p.houseId, p.slimeId, name));
    await expect(rename('!')).rejects.toMatchObject({ code: 'invalid' });
    await expect(rename((await slimeName(other)).toUpperCase())).rejects.toMatchObject({ code: 'taken' });
    expect(await rename('Первый Буль')).toEqual({ name: 'Первый Буль', price: 0 }); // неудачи бесплатное не тратят
    expect(await rename('Первый Буль')).toEqual({ name: 'Первый Буль', price: 0 });
    expect(await p.have()).toBe(7);
    await expect(rename(await slimeName(other))).rejects.toMatchObject({ code: 'taken' });
    expect(await p.have()).toBe(7);
    expect(await rename('Второй Буль')).toEqual({ name: 'Второй Буль', price: 5 });
    expect(await p.have()).toBe(2);
    await expect(rename('Третий Буль')).rejects.toMatchObject({ code: 'no_money', details: { n: 5 } });
    expect(await slimeName(p)).toBe('Второй Буль');
    // Чужого слайма не переименовать.
    await expect(tx((db) => renames.renameSlime(db, p.houseId, other.slimeId, 'Угнанный'))).rejects.toMatchObject({ code: 'not_yours' });
  });

  test('род: первое имя бесплатно, дальше 10', async () => {
    const p = await player(12);
    const rename = (name) => tx((db) => renames.renameHouse(db, p.houseId, name));
    expect(await rename('Бульки')).toEqual({ name: 'Бульки', price: 0 });
    expect(await rename('Кисели')).toEqual({ name: 'Кисели', price: 10 });
    await expect(rename('Желе')).rejects.toMatchObject({ code: 'no_money' });
    expect((await players.getHouseByUser(database, p.userId)).name).toBe('Кисели');
    expect(await p.have()).toBe(2);
  });

  test('два переименования разом: бесплатное достаётся одному', async () => {
    const p = await player(5);
    const res = await Promise.all(['Разом Один', 'Разом Два'].map((n) => tx((db) => renames.renameSlime(db, p.houseId, p.slimeId, n))));
    expect(res.map((r) => r.price).sort()).toEqual([0, 5]);
    expect(await p.have()).toBe(0);
  });

  test('постройка: первое название бесплатно, дальше 5; убрать — даром; каждое новое — в летописи с картинкой', async () => {
    const p = await player(9);
    const stranger = await player(9);
    const { rows: [c] } = await database.query('SELECT q, r, territory_id FROM cells WHERE territory_id = $1 LIMIT 1', [district[district.length - 1].id]);
    const { rows: [b] } = await database.query("INSERT INTO buildings (territory_id, q, r, kind, house_id, status, state) VALUES ($1, $2, $3, 'manor', $4, 'active', '{\"level\":2}') RETURNING *", [c.territory_id, c.q, c.r, p.houseId]);
    const rename = (name, who = p) => tx((db) => houseService.renameBuilding(db, { house_id: who.houseId }, b.id, name));
    await expect(rename('<b>')).rejects.toMatchObject({ code: 'bad_name' });
    await expect(rename('я'.repeat(25))).rejects.toMatchObject({ code: 'bad_name' });
    await expect(rename('Чужое', stranger)).rejects.toMatchObject({ code: 'no_access' });
    expect(await rename(' Тихий  Омут ')).toEqual({ name: 'Тихий Омут', price: 0 });
    expect(await rename('Тихий Омут')).toEqual({ name: 'Тихий Омут', price: 0 });
    expect(await rename('Громкий Омут')).toEqual({ name: 'Громкий Омут', price: 5 });
    expect(await p.have()).toBe(4);
    await expect(rename('Третий')).rejects.toMatchObject({ code: 'no_money', details: { n: 5 } });
    expect(await rename('')).toEqual({ name: null, price: 0 });
    expect(await p.have()).toBe(4);
    const feed = (await database.query("SELECT payload FROM outbox WHERE kind = 'feed' AND payload->>'key' = 'feed.building_named' ORDER BY id")).rows.map((r) => r.payload);
    expect(feed.map((m) => [m.lang, m.params.name, m.building.kind])).toEqual([['ru', 'Тихий Омут', 'castle'], ['en', 'Тихий Омут', 'castle'], ['ru', 'Громкий Омут', 'castle'], ['en', 'Громкий Омут', 'castle']]);
    expect(renderFeed(feed[2])).toContain('отныне зовётся <b>«Громкий Омут»</b>');
    await database.query('DELETE FROM buildings WHERE id = $1', [b.id]);
  });

  test('владения: баронство 10, графство 25, герцогство 50, королевство 100; только держатель; имя уникально на своей ступени', async () => {
    const p = await player(200);
    const stranger = await player(200);
    for (const t of district.slice(0, Math.floor(district.length / 2) + 1)) await tx((db) => land.setOwner(db, t.id, p.houseId, new Date()));
    const { rows: [unit] } = await database.query('SELECT d.region_id, r.biome_id FROM districts d JOIN regions r ON r.id = d.region_id WHERE d.id = $1', [district[0].district_id]);
    await database.query(`INSERT INTO titles (kind, unit_id, house_id) VALUES ('duchy', $1, $3), ('kingdom', $2, $3)
      ON CONFLICT (kind, unit_id) DO UPDATE SET house_id = EXCLUDED.house_id`, [unit.region_id, unit.biome_id, p.houseId]);
    const list = await renames.lands(database, p.houseId);
    expect(list.slice(0, 4).map((u) => [u.kind, u.price])).toEqual([['kingdom', 100], ['duchy', 50], ['county', 25], ['barony', 10]]);

    const rename = (kind, id, name, who = p) => tx((db) => renames.renameLand(db, who.houseId, kind, id, name));
    for (const [i, kind] of ['kingdom', 'duchy', 'county', 'barony'].entries()) {
      const before = await p.have();
      expect(await rename(kind, list[i].id, `Желейное ${i}`)).toMatchObject({ price: list[i].price });
      expect(before - await p.have()).toBe(list[i].price);
    }
    expect((await renames.lands(database, p.houseId)).slice(0, 4).map((u) => [u.name_ru, u.name_en])).toEqual([0, 1, 2, 3].map((i) => [`Желейное ${i}`, `Желейное ${i}`]));
    const cell = (await world.listBiomeCells(database)).find((c) => c.territory_id === list[3].id);
    expect(cell).toMatchObject({ territory_ru: 'Желейное 3', district_ru: 'Желейное 2', region_ru: 'Желейное 1', biome_ru: 'Желейное 0' });

    await expect(rename('barony', list[3].id, 'Чужое', stranger)).rejects.toMatchObject({ code: 'not_yours' });
    await expect(rename('barony', list[4].id, 'желейное 3')).rejects.toMatchObject({ code: 'taken' });
    // Имя, данное миром переименованной территории, тоже занято.
    await expect(rename('barony', list[4].id, list[3].name_ru)).rejects.toMatchObject({ code: 'taken' });
    expect(await p.have()).toBe(15);

    // Летопись: по событию на каждое из четырёх переименований, в обе темы, со старым именем и картинкой; отказы — без следа.
    expect(await rename('barony', list[3].id, 'Желейное 3')).toMatchObject({ price: 0 });
    const feed = await renamedFeed();
    expect(feed.map((m) => [m.lang, m.scene.type, m.scene.rank])).toEqual(
      ['kingdom', 'duchy', 'county', 'barony'].flatMap((k) => ['ru', 'en'].map((l) => [l, 'land_renamed', k])));
    for (const i of [0, 1, 2, 3]) {
      expect(renderFeed(feed[i * 2])).toContain(`«${list[i].name_ru}» отныне зовётся <b>«Желейное ${i}»</b>`);
      expect(renderFeed(feed[i * 2 + 1])).toContain(`“${list[i].name_en}” is now called <b>“Желейное ${i}”</b>`);
    }

    // Обновление названий мира имя игрока не стирает.
    await tx((db) => updateNames(db, generateMezhdurechye()));
    const { rows: [t] } = await database.query('SELECT name_ru, base_name_ru FROM territories WHERE id = $1', [list[3].id]);
    expect(t).toEqual({ name_ru: 'Желейное 3', base_name_ru: list[3].name_ru });

    // Модель сайта: титулы с ценой.
    await database.query(`UPDATE users SET tutorial = '{"steps":{},"skipped":"2026-01-01"}' WHERE user_id = $1`, [p.userId]);
    const m = await realmView(database, { user: await players.getUser(database, p.userId), house: p.house }, p.slimeId);
    expect(m.realm.titles[0]).toMatchObject({ kind: 'kingdom', price: 100, name: { ru: 'Желейное 0' } });
    expect(m.realm.nameRules).toMatchObject({ min: 2, max: 28, have: 15 });
    expect(m.actions).toContainEqual({ name: 'land_rename', kind: 'barony', id: list[3].id, price: 10 });
  });

  test('бот: владение — список с ценами, просьба, имя; слайм — бесплатно, потом цена и отказ без монет', async () => {
    const p = await player(12);
    const t = district[district.length - 1];
    await tx((db) => land.setOwner(db, t.id, p.houseId, new Date()));
    const bot = createFakeBot();
    const currentSlime = async () => players.getSlime(database, p.slimeId);
    registerSlimeHandlers(bot, { database });
    registerRealmHandlers(bot, { database, currentSlime });
    const ctx = createCtx(p.userId);
    const last = () => ctx.out.replies.at(-1);

    await bot.sendCallback(ctx, 'rl:o');
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain('rl:nl:0');
    await bot.sendCallback(ctx, 'rl:nl:0');
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain(`rl:nm:barony:${t.id}`);
    await bot.sendCallback(ctx, `rl:nm:barony:${t.id}`);
    expect(last().text).toContain('10 🪙');
    await bot.sendText(ctx, 'Тихий Омут');
    expect(ctx.out.replies.map((r) => r.text).join('\n')).toContain('🏡 Барон: Тихий Омут');
    expect((await renamedFeed()).map((m) => [m.lang, m.params.name])).toEqual([['ru', 'Тихий Омут'], ['en', 'Тихий Омут']]);
    expect(await p.have()).toBe(2);
    const alerts = ctx.out.answers?.length;
    await bot.sendCallback(ctx, `rl:nm:barony:${t.id}`); // монет не хватает — ввода не ждём
    if (alerts != null) expect(ctx.out.answers.length).toBeGreaterThan(alerts);
    await bot.sendText(ctx, 'Громкий Омут');
    expect((await land.getTerritory(database, t.id)).name_ru).toBe('Тихий Омут');
    expect(await renamedFeed()).toHaveLength(2); // без монет — без новости

    await bot.sendCallback(ctx, 's:rename');
    expect(last().text).toContain('бесплатно');
    await bot.sendText(ctx, 'Омутник');
    expect(await slimeName(p)).toBe('Омутник');
    await treasury.add(database, p.houseId, COIN, 3);
    await bot.sendCallback(ctx, 's:rename');
    expect(last().text).toMatch(/5 🪙.*в казне: 5/);
    await bot.sendText(ctx, 'Омутник Два');
    expect(ctx.out.replies.map((r) => r.text).join('\n')).toContain('списано 5 🪙');
    expect(await p.have()).toBe(0);
  });
});
