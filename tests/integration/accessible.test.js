// Режим для незрячих (GDD §8.4): картинки заменены описанием, кнопки со словами. Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createDigestService } = require('../../src/services/digestService');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerNotifyHandlers } = require('../../src/handlers/notify-handlers');
const { accessibleMiddleware } = require('../../src/middlewares/accessible');
const { createSender } = require('../../src/worker/sender');
const { mainKeyboard } = require('../../src/keyboards/main-keyboard');
const { ensurePlayer } = require('../../src/services/playerService');
const players = require('../../src/repositories/players');
const world = require('../../src/repositories/world');
const events = require('../../src/repositories/events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;

describe('главное меню со словами', () => {
  test('в режиме — значок и слово, по 3 + 2 в ряд; без режима — значки в один ряд', () => {
    const words = { slime: 'Слайм', map: 'Карта', work: 'Дела', items: 'Вещи', afk: 'АФК' };
    const kb = mainKeyboard('map', (k) => words[k]);
    expect(kb.keyboard.map((r) => r.map((b) => b.text))).toEqual([['🟢 Слайм', '🔸🗺 Карта', '🔨 Дела'], ['🎒 Вещи', '🧠 АФК']]);
    expect(mainKeyboard('map').keyboard).toEqual([[{ text: '🟢' }, { text: '🔸🗺' }, { text: '🔨' }, { text: '🎒' }, { text: '🧠' }]]);
  });
});

describeDb('режим для незрячих (PostgreSQL)', () => {
  let bot;
  let hears;
  let meadow;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.INSPIRATION_MODE = 'test';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, slime_waypoints, outbox, journal_entries, shelters, buildings,
      slimes, houses, scheduled_events, cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    meadow = (await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE c.terrain = 'meadow' AND t.is_starter_zone ORDER BY abs(c.q) + abs(c.r) LIMIT 1`)).rows[0];

    const clock = createFakeClock(NEUTRAL_TIME);
    const commands = {};
    const callbacks = [];
    const texts = [];
    hears = [];
    bot = {
      command: (n, fn) => { commands[n] = fn; },
      hears: (p, fn) => { hears.push([p, fn]); },
      on: (f, fn) => { if (f === 'message:text') texts.push(fn); },
      callbackQuery: (p, fn) => { callbacks.push([p, fn]); },
      async sendCommand(ctx, n) { ctx.message = { text: `/${n}` }; return commands[n](ctx); },
      async sendHears(ctx, text) { ctx.message = { text }; return hears.find(([p]) => (p instanceof RegExp ? p.test(text) : p === text))[1](ctx); },
      async sendCallback(ctx, data) {
        for (const [p, fn] of callbacks) {
          const m = typeof p === 'string' ? (p === data ? [data] : null) : data.match(p);
          if (m) { ctx.match = m; return fn(ctx); }
        }
        throw new Error(`Нет обработчика для ${data}`);
      }
    };
    // Картинка карты в режиме не нужна: если её попросят — тест упадёт.
    const mapPhoto = { get: async () => { throw new Error('картинка в режиме для незрячих'); }, remember() {}, forget() {} };
    registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity: createActivityService({ database, clock }), mapPhoto });
    registerNotifyHandlers(bot, { database, digest: createDigestService({ database, clock }) });
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  const accessibleCtx = async (userId) => {
    const ctx = createCtx(userId);
    await accessibleMiddleware({ database })(ctx, async () => {});
    return ctx;
  };

  test('/start один раз предлагает режим кнопкой; кнопка включает, клавиатура — со словами', async () => {
    const ctx = createCtx(18001);
    await bot.sendCommand(ctx, 'start');
    const prompt = ctx.out.replies.find((r) => r.text.includes('экранным чтецом'));
    expect(buttons(prompt.extra)).toEqual(['tu:keep', 'n:acc:go']); // «оставить имя» — путь новичка (GDD §9.2)
    await bot.sendCallback(ctx, 'n:acc:go');
    expect((await players.getUser(database, 18001)).accessible).toBe(true);
    const on = ctx.out.replies.at(-1);
    expect(on.text).toContain('включён');
    // Новичку карта ещё закрыта (путь новичка, GDD §9.4) — со словами видны 🟢 🔨 🎒.
    expect(on.extra.reply_markup.keyboard.flat().map((b) => b.text)).toContain('🔨 Дела');
    expect(on.extra.reply_markup.keyboard.flat().map((b) => b.text)).not.toContain('🗺 Карта');
    // Повторный /start больше не предлагает.
    const again = createCtx(18001);
    await bot.sendCommand(again, 'start');
    expect(again.out.replies.some((r) => r.text.includes('экранным чтецом'))).toBe(false);
  });

  test('карта — описанием по направлениям, без картинки; стрелки подписаны словами', async () => {
    const user = await players.getUser(database, 18001);
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [user.selected_slime_id, meadow.q, meadow.r]);
    const ctx = await accessibleCtx(18001);
    expect(ctx.accessible).toBe(true);
    await bot.sendHears(ctx, '🗺 Карта');
    const map = ctx.out.replies.at(-1);
    expect(map.text).toContain('Что вокруг');
    expect(map.text).toContain('Ты здесь');
    expect(map.text).toContain('Стартовая зона — здесь безопасно');
    for (const d of ['Северо-восток, 1 шаг', 'Восток, 1 шаг', 'Юго-восток, 1 шаг', 'Юго-запад, 1 шаг', 'Запад, 1 шаг', 'Северо-запад, 1 шаг']) {
      expect(map.text).toContain(d);
    }
    expect(map.text).toMatch(/день \d+/);
    const labels = map.extra.reply_markup.inline_keyboard.flat().filter((b) => /^s:mv:/.test(b.callback_data)).map((b) => b.text);
    expect(labels.find((x) => x.startsWith('↗️ Северо-восток:'))).toBeTruthy();

    // Карта биома — словами.
    await bot.sendCallback(ctx, 'bm:o');
    const biome = ctx.out.edits.at(-1) || ctx.out.replies.at(-1);
    expect(biome.text).toContain('стартовой зоне');
    // В зоне — и где её край (GDD §8.4): направление, шаги, клетка.
    expect(biome.text).toMatch(/До края: [а-яё -]+, шагов: \d+ — клетка -?\d+, -?\d+\./);
  });

  test('«дошёл» — текстом с описанием, без фото; /access выключает', async () => {
    const user = await players.getUser(database, 18001);
    await database.query('DELETE FROM outbox');
    await events.enqueueMessage(database, {
      chatId: 18001,
      payload: { key: 'move.arrived', params: { name: 'T', q: meadow.q, r: meadow.r }, localized: { territory: { ru: 'X', en: 'X' } }, keys: { terrain: 'terrain.meadow' }, mapOf: user.selected_slime_id }
    });
    const sent = [];
    const api = {
      sendMessage: async (chatId, text) => { sent.push({ kind: 'text', text }); },
      sendPhoto: async () => { sent.push({ kind: 'photo' }); return {}; }
    };
    const mapPhoto = { get: async () => ({ media: 'x', signature: 's' }), remember() {} };
    await createSender({ database, api, mapPhoto, logger: { error: () => {} } }).runOnce();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'text' });
    expect(sent[0].text).toContain('Что вокруг');

    const ctx = await accessibleCtx(18001);
    await bot.sendCommand(ctx, 'access');
    expect((await players.getUser(database, 18001)).accessible).toBe(false);
    expect(ctx.out.replies.at(-1).text).toContain('выключен');
  });
});
