// «Идти к…»: свои постройки и стройки, метки слайма (GDD §15.5). Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const waypoints = require('../../src/services/waypointService');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { createCombatService } = require('../../src/services/combatService');
const { createAfkService } = require('../../src/services/afkService');
const { registerAfkHandlers } = require('../../src/handlers/afk-handlers');
const { bearing } = require('../../src/handlers/map-describe');
const { translate } = require('../../src/locales');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;

describe('метки: лимит от «Странствия»', () => {
  test('3 + 1 за 100 практики, не больше 10', () => {
    expect(waypoints.limitFor(0)).toBe(3);
    expect(waypoints.limitFor(250)).toBe(5);
    expect(waypoints.limitFor(1000)).toBe(10);
  });

  test('имя метки: обрезка пробелов, без управляющих символов, 1–24 символа', () => {
    expect(waypoints.normalizeName('  Мой   рудник ')).toBe('Мой рудник');
    expect(waypoints.normalizeName('a\nb')).toBe('a b');
    expect(waypoints.normalizeName('   ')).toBeNull();
    expect(waypoints.normalizeName('x'.repeat(25))).toBeNull();
    expect(waypoints.normalizeName('🐸'.repeat(24))).toBe('🐸'.repeat(24));
  });
});

describeDb('«Идти к…»: постройки и метки (PostgreSQL)', () => {
  let bot;
  let cells;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, slime_waypoints, outbox, journal_entries, shelters, site_contributions,
      buildings, slimes, houses, scheduled_events, cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    cells = (await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND c.terrain IN ('field', 'meadow') ORDER BY c.territory_id, c.q, c.r LIMIT 6`)).rows;
    const clock = createFakeClock(NEUTRAL_TIME);
    bot = createFakeBot();
    registerSlimeHandlers(bot, {
      database, movement: createMovementService({ database, clock }), activity: createActivityService({ database, clock })
    });
  });

  afterAll(async () => {
    await database.close();
  });

  const reload = (s) => players.getSlime(database, s.id);
  const kbOf = (ctx) => ctx.out.edits.at(-1).extra.reply_markup.inline_keyboard.flat();

  test('свои постройки и стройки — в списке сами; путь к ним', async () => {
    const { slime } = await ensurePlayer(database, { userId: 16001, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cells[0].q, cells[0].r]);
    const st = await land.createBuilding(database, { territoryId: cells[1].territory_id, q: cells[1].q, r: cells[1].r, kind: 'storage', houseId: slime.house_id });
    await land.setStatus(database, st.id, 'active', { completedAt: new Date(), durability: 300 });
    const site = await land.createBuilding(database, { territoryId: cells[2].territory_id, q: cells[2].q, r: cells[2].r, kind: 'tavern', houseId: slime.house_id });
    const ctx = createCtx(16001);
    await bot.sendCallback(ctx, 's:goto');
    const kb = kbOf(ctx);
    expect(kb.find((b) => b.callback_data === `s:goto:b:${st.id}`).text).toContain('Склад');
    expect(kb.find((b) => b.callback_data === `s:goto:b:${site.id}`).text).toContain('Стройка');
    expect(buttons(ctx.out.edits.at(-1).extra)).not.toContain('s:wp'); // «Странствие» не освоено
    await bot.sendCallback(ctx, `s:goto:b:${st.id}`);
    expect((await reload(slime)).activity).toMatchObject({ type: 'move', target: { q: cells[1].q, r: cells[1].r } });
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [slime.id]);
    await database.query('DELETE FROM scheduled_events');
  });

  test('метки: с «Странствием», только где был, лимит; путь к метке; убрать', async () => {
    const user = await players.getUser(database, 16001);
    let slime = await players.getSlime(database, user.selected_slime_id);
    const ctx = createCtx(16001);
    await bot.sendCallback(ctx, 's:wp');
    expect(ctx.out.answers.at(-1)).toMatchObject({ show_alert: true });

    await items.saveSkill(database, slime.id, 'travel', { practice: 0, manual_successes: 5, mastered_at: new Date() }, new Date());
    // Слайм приходил на cells[3] и cells[4].
    for (const c of [cells[3], cells[4]]) {
      await database.query("INSERT INTO journal_entries (house_id, slime_id, type, params) VALUES ($1, $2, 'move.arrived', $3)",
        [slime.house_id, slime.id, { q: c.q, r: c.r }]);
    }
    await bot.sendCallback(ctx, 's:wp');
    const add = buttons(ctx.out.edits.at(-1).extra);
    expect(add).toEqual(expect.arrayContaining([
      `s:wp:a:${cells[0].q}:${cells[0].r}`, `s:wp:a:${cells[3].q}:${cells[3].r}`, `s:wp:a:${cells[4].q}:${cells[4].r}`
    ]));
    await expect(database.transaction((db) => waypoints.add(db, slime, cells[5]))).rejects.toMatchObject({ code: 'not_visited' });
    for (const c of [cells[0], cells[3], cells[4]]) await bot.sendCallback(ctx, `s:wp:a:${c.q}:${c.r}`);
    expect(await waypoints.list(database, slime.house_id)).toHaveLength(3);
    await database.query("INSERT INTO journal_entries (house_id, slime_id, type, params) VALUES ($1, $2, 'move.arrived', $3)",
      [slime.house_id, slime.id, { q: cells[5].q, r: cells[5].r }]);
    await expect(database.transaction((db) => waypoints.add(db, slime, cells[5]))).rejects.toMatchObject({ code: 'limit', details: { max: 3 } });

    // В «Идти к…» — метки; путь к метке.
    await bot.sendCallback(ctx, 's:goto');
    const mark = (await waypoints.list(database, slime.house_id)).find((w) => w.q === cells[3].q && w.r === cells[3].r);
    expect(kbOf(ctx).find((b) => b.callback_data === `s:goto:m:${mark.id}`).text).toMatch(/^📍 /);
    await bot.sendCallback(ctx, `s:goto:m:${mark.id}`);
    slime = await reload(slime);
    expect(slime.activity).toMatchObject({ type: 'move', target: { q: cells[3].q, r: cells[3].r } });

    // Назвать метку: экран метки → «Назвать» → имя текстом; в «Идти к…» — с именем.
    await bot.sendCallback(ctx, 's:wp');
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain(`s:wp:e:${mark.id}`);
    await bot.sendCallback(ctx, `s:wp:e:${mark.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).toEqual(expect.arrayContaining([`s:wp:n:${mark.id}`, `s:wp:x:${mark.id}`]));
    await bot.sendCallback(ctx, `s:wp:n:${mark.id}`);
    expect(ctx.out.replies.at(-1).text).toContain('Как назвать метку');
    await bot.sendText(ctx, 'x'.repeat(30));
    expect(ctx.out.replies.at(-1).text).toContain('от 1 до 24');
    await bot.sendText(ctx, '  Лягушачий <пруд> ');
    expect(ctx.out.replies.at(-1).text).toContain('Лягушачий &lt;пруд&gt;');
    await bot.sendCallback(ctx, 's:goto');
    expect(kbOf(ctx).find((b) => b.callback_data === `s:goto:m:${mark.id}`).text).toBe(`📍 Лягушачий <пруд> (${require('../../src/sim/coords').text(cells[3])})`);
    await bot.sendText(ctx, 'ещё имя'); // ожидание снято — текст не меняет метку
    expect((await waypoints.list(database, slime.house_id)).find((w) => w.id === mark.id).name).toBe('Лягушачий <пруд>');

    // Перезапуск бота между «Назвать» и ответом: ожидание в базе — имя всё равно сохранится.
    await bot.sendCallback(ctx, `s:wp:n:${mark.id}`);
    const restarted = createFakeBot();
    const clock2 = createFakeClock(NEUTRAL_TIME);
    registerSlimeHandlers(restarted, {
      database, movement: createMovementService({ database, clock: clock2 }), activity: createActivityService({ database, clock: clock2 })
    });
    await restarted.sendText(ctx, 'Каменный карьер у реки');
    expect((await waypoints.list(database, slime.house_id)).find((w) => w.id === mark.id).name).toBe('Каменный карьер у реки');

    await bot.sendCallback(ctx, `s:wp:e:${mark.id}`);
    await bot.sendCallback(ctx, `s:wp:x:${mark.id}`);
    expect(await waypoints.list(database, slime.house_id)).toHaveLength(2);
  });

  test('метки общие для рода: второй слайм видит их и идёт к ним; лимит — по лучшему «Странствию»', async () => {
    const user = await players.getUser(database, 16001);
    const first = await players.getSlime(database, user.selected_slime_id);
    // Второй слайм того же рода, без «Странствия».
    const { rows: [second] } = await database.query(
      `INSERT INTO slimes (house_id, ordinal, name, q, r) VALUES ($1, 2, 'Второй', $2, $3) RETURNING *`,
      [first.house_id, cells[0].q, cells[0].r]
    );
    const marks = await waypoints.list(database, first.house_id);
    await database.query('UPDATE users SET selected_slime_id = $2 WHERE user_id = $1', [16001, second.id]);
    const ctx = createCtx(16001);
    await bot.sendCallback(ctx, 's:goto');
    expect(kbOf(ctx).map((b) => b.callback_data)).toEqual(expect.arrayContaining(marks.map((w) => `s:goto:m:${w.id}`)));
    expect(buttons(ctx.out.edits.at(-1).extra)).not.toContain('s:wp'); // править — только со «Странствием»
    const away = marks.find((w) => !(w.q === cells[0].q && w.r === cells[0].r));
    await bot.sendCallback(ctx, `s:goto:m:${away.id}`);
    expect((await players.getSlime(database, second.id)).activity).toMatchObject({ type: 'move', target: { q: away.q, r: away.r } });
    // Лимит рода — по лучшему: у первого 250 практики → 5 меток.
    await items.saveSkill(database, first.id, 'travel', { practice: 250, manual_successes: 5, mastered_at: new Date() }, new Date());
    expect(await waypoints.limitOf(database, first.house_id)).toBe(5);
    await database.query('UPDATE users SET selected_slime_id = $2 WHERE user_id = $1', [16001, first.id]);
  });

  test('режим для незрячих (GDD §8.4): в «Идти к…» на карте и в АФК — направление и шаги; у зрячих — нет', async () => {
    const { slime } = await ensurePlayer(database, { userId: 16002, firstName: 'A', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cells[0].q, cells[0].r]);
    const st = await land.createBuilding(database, { territoryId: cells[5].territory_id, q: cells[5].q, r: cells[5].r, kind: 'storage', houseId: slime.house_id });
    await land.setStatus(database, st.id, 'active', { completedAt: new Date(), durability: 300 });
    const way = ` — ${bearing((k, p) => translate('ru', k, p), cells[0], cells[5])}`;
    expect(way).toMatch(/шагов: \d+/);

    const clock = createFakeClock(NEUTRAL_TIME);
    const movement = createMovementService({ database, clock });
    const activity = createActivityService({ database, clock });
    const afk = createAfkService({ database, clock, movement, activity, combat: createCombatService({ database, clock }) });
    const b2 = createFakeBot();
    const screen = registerSlimeHandlers(b2, { database, movement, activity });
    registerAfkHandlers(b2, { database, afk, ...screen });
    const id = await afk.addPreset(slime.id, 'forage_eat', 'Путь');

    const blind = createCtx(16002);
    blind.accessible = true;
    await b2.sendCallback(blind, 's:goto');
    const mapBtn = kbOf(blind).find((b) => b.callback_data === `s:goto:b:${st.id}`).text;
    expect(mapBtn.endsWith(way)).toBe(true);
    expect(kbOf(blind).find((b) => b.callback_data === 's:goto:start').text).toMatch(/шагов: \d+$/);
    await b2.sendCallback(blind, `k:at:${id}:go`);
    const afkKb = kbOf(blind);
    expect(afkKb.find((b) => b.callback_data === `k:ag:${id}:b${st.id}`).text.endsWith(way)).toBe(true);
    expect(afkKb.find((b) => b.callback_data === `k:ag:${id}:start`).text).toMatch(/шагов: \d+$/);
    // У «откуда начал» и убежища клетка заранее неизвестна — без направления.
    expect(afkKb.find((b) => b.callback_data === `k:ag:${id}:shelter`).text).not.toContain('шагов');

    // Регрессия: у зрячих подписи прежние — без направления.
    const sighted = createCtx(16002);
    await b2.sendCallback(sighted, 's:goto');
    expect(kbOf(sighted).every((b) => !b.text.includes('шагов:'))).toBe(true);
    await b2.sendCallback(sighted, `k:at:${id}:go`);
    expect(kbOf(sighted).every((b) => !b.text.includes('шагов:'))).toBe(true);
  });
});
