// Путь новичка и поэтапное открытие интерфейса (GDD §9.2, §9.4). Нужна DATABASE_URL_TEST.
// Шаги закрываются событиями игры, каждый — реплика голоса через очередь воркера одним сообщением;
// кнопки открываются по шагам; подсказка самоиграйки — один раз; «⏭ Пропустить» открывает всё.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createMovementService } = require('../../src/services/movementService');
const { createActivityService } = require('../../src/services/activityService');
const { createCombatService } = require('../../src/services/combatService');
const { createAfkService } = require('../../src/services/afkService');
const { createDigestService } = require('../../src/services/digestService');
const { createInspirationService } = require('../../src/services/inspirationService');
const { createScheduler } = require('../../src/worker/scheduler');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerLifeHandlers } = require('../../src/handlers/life-handlers');
const { registerAfkHandlers } = require('../../src/handlers/afk-handlers');
const { registerInspirationHandlers } = require('../../src/handlers/inspiration-handlers');
const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
const { attachTutorial } = require('../../src/middlewares/tutorial');
const tutorialService = require('../../src/services/tutorialService');
const { ensurePlayer } = require('../../src/services/playerService');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { renderMessage } = require('../../src/worker/sender');
const { MASTERY_SUCCESSES } = require('../../src/constants/skills');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const HOUR = 60 * 60 * 1000;
const USER = 9101;

describeDb('путь новичка (PostgreSQL)', () => {
  let bot;
  let clock;
  let activity;
  let afk;
  let digest;
  let scheduler;
  let meadow;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.INSPIRATION_MODE = 'test';
    process.env.ADMIN_IDS = String(USER);
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, world_firsts, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    meadow = (await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE c.terrain = 'meadow' AND t.is_starter_zone ORDER BY abs(c.q) + abs(c.r) LIMIT 1`)).rows[0];
    clock = createFakeClock('2026-12-12T09:00:00Z');
    const movement = createMovementService({ database, clock });
    activity = createActivityService({ database, clock, rngFor: () => ({ next: () => 0 }) }); // сбор всегда удачный
    const combat = createCombatService({ database, clock });
    afk = createAfkService({ database, clock, movement, activity, combat });
    digest = createDigestService({ database, clock });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, [movement.STEP_EVENT]: movement.handleStepEvent, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, [afk.THINK_EVENT]: afk.handleThinkEvent }
    });
    bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLifeHandlers(bot, { database, activity, combat, ...screen });
    registerAfkHandlers(bot, { database, afk, ...screen });
    registerInspirationHandlers(bot, { database, inspiration: createInspirationService({ database, clock }), ...screen });
    registerAdminHandlers(bot, { database, combat });
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    delete process.env.ADMIN_IDS;
    await database.close();
  });

  /** Контекст с состоянием пути из базы — как middleware. */
  async function ctxFor(userId) {
    const ctx = createCtx(userId);
    const user = await players.getUser(database, userId);
    attachTutorial(ctx, user ? user.tutorial : {});
    return ctx;
  }

  const tutorialOf = async (userId) => (await players.getUser(database, userId)).tutorial;
  /** Экран раздела — как по кнопке m:<раздел> (правкой сообщения). */
  const screen = async (userId, section = 'slime') => {
    const ctx = await ctxFor(userId);
    await bot.sendCallback(ctx, `m:${section}`);
    return ctx.out.edits.at(-1);
  };
  async function lastTutorialMessage() {
    const { rows } = await database.query("SELECT payload FROM outbox WHERE payload->>'key' LIKE 'tutorial.%' ORDER BY id DESC LIMIT 1");
    return rows[0]?.payload || null;
  }
  async function finishActivity() {
    clock.advance(HOUR);
    await scheduler.runOnce();
  }

  test('новичок: три кнопки меню, строка «Шаг 1 из 8», скрытые кнопки; «Оставить имя» — шаг 1 с репликой', async () => {
    const ctx = createCtx(USER);
    await bot.sendCommand(ctx, 'start');
    expect(ctx.out.replies[0].extra.reply_markup.keyboard[0].map((b) => b.text)).toEqual(['🔸🟢', '🔨', '🎒']);
    expect(ctx.out.replies[0].text).toContain('три кнопки');
    expect(buttons(ctx.out.replies[1].extra)).toContain('tu:keep');

    const s = await screen(USER);
    expect(s.text).toContain('Шаг 1 из 8');
    expect(s.text).toContain('имя');
    const b = buttons(s.extra);
    expect(b).toEqual(expect.arrayContaining(['tu:skip', 's:rename', 'g:o', 'm:slime']));
    for (const hidden of ['a:skills', 'i:open', 's:list', 'bk:o', 'qb:my', 'rl:o', 'ho:o', 'au:o', 'pt:o', 'n:digest', 'n:open']) expect(b).not.toContain(hidden);
    // В Делах — сбор и сон, без ремесла и земли; в Вещах — без снаряжения.
    expect(buttons((await screen(USER, 'work')).extra)).not.toEqual(expect.arrayContaining(['a:cook']));
    expect(buttons((await screen(USER, 'work')).extra)).not.toContain('l:open');
    expect(buttons((await screen(USER, 'work')).extra)).toContain('a:sleep');
    expect(buttons((await screen(USER, 'items')).extra)).not.toContain('a:gear');

    await bot.sendCallback(await ctxFor(USER), 'tu:keep');
    expect((await tutorialOf(USER)).steps.name).toBeDefined();
    const msg = await lastTutorialMessage();
    expect(msg.key).toBe('tutorial.step_done');
    const text = renderMessage(msg, 'ru');
    expect(text).not.toContain('{{');
    expect(text).toContain('Шаг 2 из 8');
    expect(text).toContain('собери');
    expect(msg.buttons).toEqual([{ key: 'tutorial.btn_gather', data: 'tu:go:work' }]);
    expect(renderMessage(msg, 'en')).toContain('Step 2 of 8');
  });

  test('сбор вручную закрывает шаг 2: открываются Навыки, 🗺 Карта и ремесло; еда — шаг 3', async () => {
    const user = await players.getUser(database, USER);
    const slimeId = user.selected_slime_id;
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slimeId, meadow.q, meadow.r]);
    await activity.startGather(slimeId, 'berries');
    await finishActivity();
    const t = await tutorialOf(USER);
    expect(t.steps.gather).toBeDefined();
    expect((await lastTutorialMessage()).keys.next).toBe('tutorial.hint_eat');
    const ctx = await ctxFor(USER);
    expect(ctx.menuSections).toEqual(['slime', 'map', 'work', 'items']);
    expect(buttons((await screen(USER)).extra)).toContain('a:skills');
    expect(buttons((await screen(USER, 'map')).extra)).toEqual(expect.arrayContaining(['s:mv:e', 's:goto']));
    expect(buttons((await screen(USER, 'map')).extra)).not.toContain('bm:o');
    // Ремесло — уже на шаге «Съешь»: злаки, грибы и рыбу едят приготовленными (баг 2026-12-14).
    expect(buttons((await screen(USER, 'work')).extra)).toContain('a:cook');
    expect((await screen(USER)).text).toContain('Ремесло');
    // Журнал: воронка.
    const { rows } = await database.query("SELECT params->>'step' AS s FROM journal_entries WHERE type = 'tutorial.step' ORDER BY id");
    expect(rows.map((r) => r.s)).toEqual(['name', 'gather']);

    const berries = (await items.listInventory(database, slimeId)).find((i) => i.type_key === 'berries');
    const eat = await ctxFor(USER);
    await bot.sendCallback(eat, `a:eat:${berries.id}`);
    expect((await tutorialOf(USER)).steps.eat).toBeDefined();
    expect(buttons((await screen(USER, 'work')).extra)).toContain('a:cook');
    // Строка шага освоения — с прогрессом удач.
    const s = await screen(USER);
    expect(s.text).toContain('Шаг 4 из 8');
    expect(s.text).toContain(`удач: 1 из ${MASTERY_SUCCESSES}`);
  });

  test('освоение — шаг 4: открывается 🧠 АФК; сценарий, ✨, АФК — шаги 5–7; сводка завершает путь голосом', async () => {
    const slimeId = (await players.getUser(database, USER)).selected_slime_id;
    for (let i = 1; i < MASTERY_SUCCESSES; i++) {
      await activity.startGather(slimeId, 'berries');
      await finishActivity();
    }
    expect((await tutorialOf(USER)).steps.master).toBeDefined();
    expect((await ctxFor(USER)).menuSections).toEqual(['slime', 'map', 'work', 'items', 'afk']);
    let s = await screen(USER, 'afk');
    expect(buttons(s.extra)).toContain('k:add');
    for (const hidden of ['k:on', 'i:open', 'k:r']) expect(buttons(s.extra)).not.toContain(hidden);

    const scId = await afk.addPreset(slimeId, 'forage_eat', 'Сбор');
    expect((await tutorialOf(USER)).steps.scenario).toBeDefined();
    expect(buttons((await screen(USER, 'afk')).extra)).toContain('i:open');
    // В редакторе сценария — без порога здоровья, сезонов и склада.
    const ed = await ctxFor(USER);
    await bot.sendCallback(ed, `k:s:${scId}`);
    const edButtons = buttons(ed.out.edits.at(-1).extra);
    expect(edButtons).toContain(`k:rep:${scId}`);
    for (const hidden of [`k:hp:${scId}`, `k:sea:${scId}`, `k:stk:${scId}`]) expect(edButtons).not.toContain(hidden);
    // Имя сценария (GDD §3.5.6) — уже на пути: кнопка → имя текстом → в базе и на экране.
    expect(edButtons).toContain(`k:ren:${scId}`);
    await bot.sendCallback(ed, `k:ren:${scId}`);
    expect(ed.out.replies.at(-1).text).toContain('Как назвать сценарий «Сбор»');
    await bot.sendText(ed, '  Ягодный   круг ');
    expect(ed.out.replies.at(-1).text).toContain('теперь называется «<b>Ягодный круг</b>»');
    const renamed = (await players.getSlime(database, slimeId)).behavior.scenarios.find((x) => x.id === scId);
    expect(renamed.name).toBe('Ягодный круг');
    await bot.sendCallback(ed, `k:s:${scId}`);
    expect(ed.out.edits.at(-1).text).toContain('<b>Ягодный круг</b>');

    await bot.sendCallback(await ctxFor(USER), 'i:open');
    expect((await tutorialOf(USER)).steps.inspiration).toBeDefined();
    expect(buttons((await screen(USER, 'afk')).extra)).toContain('k:on');

    await afk.toggleScenario(slimeId, scId);
    await afk.setAfk(slimeId, true);
    expect((await tutorialOf(USER)).steps.afk).toBeDefined();
    s = await screen(USER);
    expect(s.text).toContain('Шаг 8 из 8');
    expect(buttons(s.extra)).toContain('n:digest');
    expect(buttons(s.extra)).not.toContain('rl:o');

    // Первая сводка: голос в её начале, путь пройден — открыто всё.
    await database.transaction((db) => digest.sendDigest(db, USER));
    const { rows } = await database.query("SELECT payload FROM outbox WHERE kind = 'digest' ORDER BY id DESC LIMIT 1");
    expect(rows[0].payload.text).toContain('Путь новичка пройден');
    expect(rows[0].payload.text.indexOf('Путь новичка')).toBeLessThan(rows[0].payload.text.indexOf('сводка'));
    const t = await tutorialOf(USER);
    expect(t.steps.digest).toBeDefined();
    s = await screen(USER);
    expect(s.text).not.toContain('Шаг ');
    expect(buttons(s.extra)).toEqual(expect.arrayContaining(['rl:o', 'au:o', 'pt:o', 'n:open']));
    // Повторная сводка голос не добавляет.
    await database.query("UPDATE outbox SET status = 'sent'");
    await database.query('INSERT INTO journal_entries (house_id, slime_id, type, params, created_at) SELECT house_id, id, $1, $2, $4 FROM slimes WHERE id = $3',
      ['gather.success', JSON.stringify({ resource: 'berries', quantity: 1 }), slimeId, new Date(clock.now().getTime() + 60000)]);
    clock.advance(HOUR);
    await database.transaction((db) => digest.sendDigest(db, USER));
    const again = await database.query("SELECT payload FROM outbox WHERE kind = 'digest' AND status = 'pending'");
    expect(again.rows[0].payload.text).not.toContain('Путь новичка');
  });

  test('самоиграйка: сбор за игрока шаг не закрывает; подсказка с текущим шагом — один раз', async () => {
    const { slime } = await ensurePlayer(database, { userId: 9102, firstName: 'B', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3, last_busy_at = $4 WHERE id = $1', [slime.id, meadow.q, meadow.r, new Date(clock.now().getTime() - 2 * HOUR)]);
    expect(await afk.autoplayTick()).toBeGreaterThanOrEqual(1);
    let msg = await lastTutorialMessage();
    expect(msg.key).toBe('tutorial.autoplay_hint');
    const text = renderMessage(msg, 'ru');
    expect(text).not.toContain('{{');
    expect(text).toContain('Шаг 1 из 8');
    expect((await tutorialOf(9102)).hints.autoplay).toBeDefined();
    // Сбор в самоиграйке — не ручной: шаг 2 не закрыт.
    await activity.startGather(slime.id, 'berries');
    await finishActivity();
    expect((await tutorialOf(9102)).steps.gather).toBeUndefined();
    // Снова ушёл в самоиграйку — подсказки больше нет.
    await database.query("UPDATE outbox SET status = 'sent'");
    await database.query('UPDATE slimes SET autoplay_since = NULL, activity = NULL, last_busy_at = $2 WHERE id = $1', [slime.id, new Date(clock.now().getTime() - 2 * HOUR)]);
    await afk.autoplayTick();
    const { rows } = await database.query("SELECT 1 FROM outbox WHERE status = 'pending' AND payload->>'key' = 'tutorial.autoplay_hint'");
    expect(rows).toHaveLength(0);
  });

  test('«⏭ Пропустить»: вопрос, затем всё открыто; /admin_path ставит путь на шаг', async () => {
    await ensurePlayer(database, { userId: 9103, firstName: 'C', language: 'ru' });
    let ctx = await ctxFor(9103);
    await bot.sendCallback(ctx, 'tu:skip');
    expect(buttons(ctx.out.edits.at(-1).extra)).toEqual(['tu:skipok', 'm:slime']);
    ctx = await ctxFor(9103);
    await bot.sendCallback(ctx, 'tu:skipok');
    expect(ctx.out.replies[0].extra.reply_markup.keyboard[0]).toHaveLength(5);
    expect((await tutorialOf(9103)).skipped).toBeDefined();
    const s = ctx.out.replies.at(-1);
    expect(s.text).not.toContain('Шаг ');
    expect(buttons(s.extra)).toEqual(expect.arrayContaining(['a:skills', 'i:open', 'rl:o']));
    // Пройденный путь шаги не трогают.
    await database.transaction((db) => tutorialService.complete(db, { userId: 9103, step: 'gather' }));
    expect((await tutorialOf(9103)).steps).toEqual({});

    ctx = await ctxFor(USER);
    await bot.sendCommand(ctx, 'admin_path', '/admin_path 5');
    ctx.match = '5';
    await bot.sendCommand(ctx, 'admin_path');
    const t = await tutorialOf(USER);
    expect(Object.keys(t.steps).sort()).toEqual(['eat', 'gather', 'master', 'name']);
    expect((await screen(USER)).text).toContain('Шаг 5 из 8');
    ctx = await ctxFor(USER);
    ctx.match = 'done';
    await bot.sendCommand(ctx, 'admin_path');
    expect((await screen(USER)).text).not.toContain('Шаг ');
  });
});
