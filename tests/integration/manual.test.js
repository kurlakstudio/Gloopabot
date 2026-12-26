// Ручное управление (GDD §3.4, §3.13.2): ручное действие выключает АФК; выбросить из сумки.
// Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createCombatService } = require('../../src/services/combatService');
const { createAfkService } = require('../../src/services/afkService');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerLifeHandlers } = require('../../src/handlers/life-handlers');
const { manualTakeover, isManualAction } = require('../../src/handlers/manual-takeover');
const { ensurePlayer } = require('../../src/services/playerService');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;

describe('ручные действия: какие кнопки выключают АФК', () => {
  test('шаг, путь, сбор, охота — да; экраны и настройки — нет', () => {
    for (const d of ['s:mv:se', 's:goto:start', 'a:g:berries', 'a:hunt', 'r:5', 'st:w:1:guard', 'wr:s']) expect(isManualAction(d)).toBe(true);
    for (const d of ['m:map', 'm:afk', 'k:s:abc', 'a:inv', 'a:dr', 'a:drq:1:all', 'h:bd:3']) expect(isManualAction(d)).toBe(false);
    // Ход в бою — ручное действие (баг 2026-12-12); «Вернуться к бою» — только экран.
    for (const d of ['f:melee', 'f:ranged', 'f:block', 'f:flee']) expect(isManualAction(d)).toBe(true);
    expect(isManualAction('f:view')).toBe(false);
  });
});

describe('непонятный текст', () => {
  test('бот не молчит: подсказывает кнопки; в группе — молчит', async () => {
    const { registerFallbackHandlers } = require('../../src/handlers/fallback-handlers');
    const bot = createFakeBot();
    registerFallbackHandlers(bot);
    const ctx = { ...createCtx(1), chat: { type: 'private' } };
    await bot.sendText(ctx, 'привет');
    expect(ctx.out.replies[0].text).toContain('Не понял');
    expect(ctx.out.replies[0].extra.reply_markup.keyboard.flat().length).toBe(5);
    const group = { ...createCtx(1), chat: { type: 'supergroup' } };
    await bot.sendText(group, 'привет');
    expect(group.out.replies).toHaveLength(0);
  });
});

describeDb('ручное управление (PostgreSQL)', () => {
  let clock;
  let afk;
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

  let nextUser = 15000;
  async function newSlime() {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, meadow.q, meadow.r]);
    await items.saveSkill(database, slime.id, 'foraging', { practice: 5, manual_successes: 5, mastered_at: new Date() }, new Date());
    return { slime: await players.getSlime(database, slime.id), userId: nextUser };
  }

  function setup() {
    clock = createFakeClock(NEUTRAL_TIME);
    const movement = createMovementService({ database, clock });
    const activity = createActivityService({ database, clock, rngFor: () => ({ next: () => 0 }) });
    const combat = createCombatService({ database, clock });
    afk = createAfkService({ database, clock, movement, activity, combat });
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLifeHandlers(bot, { database, activity, combat, ...screen });
    return bot;
  }

  test('ручной шаг в АФК: АФК выключается, игроку — сообщение; без АФК — тихо', async () => {
    setup();
    const { slime, userId } = await newSlime();
    const id = await afk.addPreset(slime.id, 'forage_eat', 'Собирать');
    await afk.toggleScenario(slime.id, id);
    await afk.setAfk(slime.id, true);
    const mw = manualTakeover({ database, afk });
    const ctx = { ...createCtx(userId), callbackQuery: { data: 's:mv:se' } };
    let passed = false;
    await mw(ctx, async () => { passed = true; });
    expect(passed).toBe(true);
    expect((await players.getSlime(database, slime.id)).afk).toBe(false);
    expect(ctx.out.replies[0].text).toContain('АФК выключен');

    const ctx2 = { ...createCtx(userId), callbackQuery: { data: 's:mv:se' } };
    await mw(ctx2, async () => {});
    expect(ctx2.out.replies).toHaveLength(0);
    // Экран — не ручное действие: АФК не трогаем.
    await afk.setAfk(slime.id, true);
    await mw({ ...createCtx(userId), callbackQuery: { data: 'm:map' } }, async () => {});
    expect((await players.getSlime(database, slime.id)).afk).toBe(true);
  });

  test('«Ещё раз» из уведомления: нажатое сообщение сразу становится «Делами» с новым занятием', async () => {
    const bot = setup();
    const { slime, userId } = await newSlime();
    const ctx = createCtx(userId);
    await bot.sendCallback(ctx, 'a:ga:berries');
    expect(ctx.out.answers.at(-1)).toBe('Принимаюсь!');
    expect(ctx.out.replies).toHaveLength(0); // не новым сообщением
    expect(ctx.out.edits.at(-1).text).toContain('Собирает: 🫐 Ягоды');
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain('s:stop:work');
    expect((await players.getSlime(database, slime.id)).activity.type).toBe('gather');
  });

  test('перенос сливает одинаковые стопки (склад); разное качество и вещи с прочностью — отдельно', async () => {
    const trades = require('../../src/repositories/trades');
    const { slime } = await newSlime();
    const ST = 990001; // условный склад
    const stack = async (typeKey, quantity, extra = {}) => (await database.query(
      `INSERT INTO items (type_key, quantity, quality, durability, container_type, container_id) VALUES ($1, $2, $3, $4, 'slime', $5) RETURNING *`,
      [typeKey, quantity, extra.quality ?? 3, extra.durability ?? null, slime.id]
    )).rows[0];
    const inStorage = async () => (await database.query(
      "SELECT type_key, quantity, quality FROM items WHERE container_type = 'storage' AND container_id = $1 ORDER BY type_key, quality", [ST]
    )).rows.map((r) => `${r.type_key}:${r.quality}:${r.quantity}`);
    await database.transaction(async (db) => {
      await trades.moveItem(db, await stack('hide', 3), 3, 'storage', ST);
      await trades.moveItem(db, await stack('hide', 2), 2, 'storage', ST);
      const part = await stack('hide', 5);
      await trades.moveItem(db, part, 1, 'storage', ST); // часть стопки — тоже в ту же
      await trades.moveItem(db, await stack('hide', 1, { quality: 4 }), 1, 'storage', ST);
      await trades.moveItem(db, await stack('club', 1, { durability: 40 }), 1, 'storage', ST);
      await trades.moveItem(db, await stack('club', 1, { durability: 40 }), 1, 'storage', ST);
    });
    expect(await inStorage()).toEqual(['club:3:1', 'club:3:1', 'hide:3:6', 'hide:4:1']);
    expect((await items.countByType(database, slime.id)).hide).toBe(4); // от стопки 5 осталось 4
  });

  test('имя рода: задать текстом (переживает перезапуск), занятое — нельзя; видно на экране слайма', async () => {
    const bot = setup();
    const a = await newSlime();
    const b = await newSlime();
    const ctx = createCtx(a.userId);
    await bot.sendCallback(ctx, 's:hn');
    expect(ctx.out.replies.at(-1).text).toContain('Как назовём род');
    const restarted = setup(); // перезапуск между кнопкой и ответом
    await restarted.sendText(ctx, '  Каменные  Сердца ');
    expect((await players.getHouseByUser(database, a.userId)).name).toBe('Каменные Сердца');
    expect(ctx.out.replies.at(-1).text).toContain('Каменные Сердца');
    const other = createCtx(b.userId);
    await restarted.sendCallback(other, 's:hn');
    await restarted.sendText(other, 'каменные сердца');
    expect(other.out.replies.at(-1).text).toContain('уже у другого рода');
    await restarted.sendCallback(ctx, 'm:slime');
    expect(ctx.out.edits.at(-1).text).toContain('род «Каменные Сердца»');
  });

  test('экран слайма: что даёт съеденная еда и сколько ещё действует', async () => {
    const bot = setup();
    const { slime, userId } = await newSlime();
    const ctx = createCtx(userId);
    await bot.sendCallback(ctx, 'm:slime');
    expect(ctx.out.edits.at(-1).text).toContain('Сытость: пусто');
    expect(ctx.out.edits.at(-1).text).toMatch(/🎭 Характер: \S+ /); // новому слайму — случайный (GDD §3.5.7)
    await database.query('UPDATE slimes SET autoplay_since = $2 WHERE id = $1', [slime.id, new Date(Date.now() - 2 * 3600 * 1000)]);
    await bot.sendCallback(ctx, 'm:slime');
    expect(ctx.out.edits.at(-1).text).toContain('🌀 самоиграйка уже 2 ч');
    // Самоиграйка без занятия — подсказки нет; занята (бой с пнём) — «Любое твоё действие… вернёт его тебе».
    expect(ctx.out.edits.at(-1).text).not.toContain('Это самоиграйка');
    await database.query(`UPDATE slimes SET activity = '{"type":"fight","monster":"stump","monster_hp":200,"round":1,"afk":true}' WHERE id = $1`, [slime.id]);
    await bot.sendCallback(ctx, 'm:work');
    expect(ctx.out.edits.at(-1).text).toContain('🌀 Это самоиграйка');
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain('f:view');
    await database.query('UPDATE slimes SET autoplay_since = NULL, activity = NULL WHERE id = $1', [slime.id]);
    await bot.sendCallback(ctx, 'm:work');
    expect(ctx.out.edits.at(-1).text).not.toContain('Это самоиграйка');
    await bot.sendCallback(ctx, 'm:slime');
    // Справочник (GDD §8.5) — кнопкой с экрана слайма.
    expect(ctx.out.edits.at(-1).extra.reply_markup.inline_keyboard.flat().map((b) => b.callback_data)).toContain('g:o');
    await database.query('UPDATE slimes SET food_slots = $2 WHERE id = $1', [slime.id, JSON.stringify([{ food: 'berries', eaten_at: new Date().toISOString() }])]);
    await bot.sendCallback(ctx, 'm:slime');
    const text = ctx.out.edits.at(-1).text;
    expect(text).toContain('занятия быстрее на 5 %');
    expect(text).toContain('🫐 Ягоды 🔵: +5 ❤️ +10 ⚡ к максимуму · сила 100 %'); // слот без качества — 🔵
    // ⚪ ягоды — бонус ×0,6 (GDD §3.5.2).
    await database.query('UPDATE slimes SET food_slots = $2 WHERE id = $1', [slime.id, JSON.stringify([{ food: 'berries', quality: 1, eaten_at: new Date().toISOString() }])]);
    await bot.sendCallback(ctx, 'm:slime');
    expect(ctx.out.edits.at(-1).text).toContain('🫐 Ягоды ⚪: +3 ❤️ +6 ⚡ к максимуму');
    await database.query('UPDATE slimes SET food_slots = $2 WHERE id = $1', [slime.id, JSON.stringify([{ food: 'berries', eaten_at: new Date().toISOString() }])]);
    // На экране «Дела» — то же про еду и надетое снаряжение.
    await database.query(
      "INSERT INTO items (type_key, quantity, durability, container_type, container_id, equipped_slot) VALUES ('club', 1, 36, 'slime', $1, 'weapon')", [slime.id]
    );
    await bot.sendCallback(ctx, 'm:work');
    const work = ctx.out.edits.at(-1).text;
    expect(work).toContain('Сытость: занятия быстрее на 5 %');
    expect(work).toContain('🛡 Надето: 🏏 Дубина 36/60');
    expect(work).not.toContain('Отдых');
    // Выспался в убежище: отдых на «Делах» — сколько и что значит (реальные часы, как еда).
    await database.query('UPDATE slimes SET rested_until = $2, rest_bonus = 0.1 WHERE id = $1', [slime.id, new Date(Date.now() + 4 * 3600 * 1000 - 60000)]);
    await bot.sendCallback(ctx, 'm:work');
    const rested = ctx.out.edits.at(-1).text;
    expect(rested).toContain('✨ Отдых: +10 % к росту практики всех навыков · ещё 3 ч');
    expect(rested).toContain('прокачивает навыки быстрее');
  });

  test('выбросить: выбор стопки, 1 шт или всё; надетое не выбросить', async () => {
    const bot = setup();
    const { slime, userId } = await newSlime();
    await items.addToInventory(database, slime.id, { typeKey: 'berries', quantity: 5 });
    const ctx = createCtx(userId);
    await bot.sendCallback(ctx, 'm:items');
    expect(buttons(ctx.out.edits.at(-1)?.extra || ctx.out.replies.at(-1).extra)).toContain('a:dr');
    await bot.sendCallback(ctx, 'a:dr');
    const berries = (await items.listInventory(database, slime.id)).find((i) => i.type_key === 'berries');
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain(`a:dr:${berries.id}`);
    await bot.sendCallback(ctx, `a:dr:${berries.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).toEqual(expect.arrayContaining([`a:drq:${berries.id}:1`, `a:drq:${berries.id}:all`]));
    await bot.sendCallback(ctx, `a:drq:${berries.id}:1`);
    expect((await items.countByType(database, slime.id)).berries).toBe(4);
    await bot.sendCallback(ctx, `a:drq:${berries.id}:all`);
    expect((await items.countByType(database, slime.id)).berries || 0).toBe(0);
    const { rows } = await database.query("SELECT params FROM journal_entries WHERE slime_id = $1 AND type = 'item.dropped' ORDER BY id", [slime.id]);
    expect(rows.map((r) => r.params.quantity)).toEqual([1, 4]);

    const { rows: [sword] } = await database.query(
      "INSERT INTO items (type_key, quantity, durability, container_type, container_id, equipped_slot) VALUES ('copper_sword', 1, 120, 'slime', $1, 'weapon') RETURNING id",
      [slime.id]
    );
    await bot.sendCallback(ctx, `a:drq:${sword.id}:all`);
    expect(ctx.out.answers.at(-1)).toMatchObject({ show_alert: true, text: 'Сначала сними предмет.' });
    expect((await database.query('SELECT 1 FROM items WHERE id = $1', [sword.id])).rows).toHaveLength(1);
  });
});
