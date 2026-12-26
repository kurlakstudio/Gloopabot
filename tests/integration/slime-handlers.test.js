// Интеграция: экраны бота слоя 1 (старт, экран слайма, движение, имя) на PostgreSQL.
// Нужна DATABASE_URL_TEST (все таблицы в ней очищаются!). Без неё — пропуск.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createMovementService } = require('../../src/services/movementService');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerLifeHandlers } = require('../../src/handlers/life-handlers');
const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
const { createActivityService } = require('../../src/services/activityService');
const { createCombatService } = require('../../src/services/combatService');
const { createAfkService } = require('../../src/services/afkService');
const { registerAfkHandlers } = require('../../src/handlers/afk-handlers');
const items = require('../../src/repositories/items');
const { assertTelegramHtml } = require('../utils/telegram-html');
const { translate, localeMiddleware } = require('../../src/locales');
const players = require('../../src/repositories/players');
const world = require('../../src/repositories/world');
const behaviorSim = require('../../src/sim/behavior');
const coords = require('../../src/sim/coords');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;

/** Минимальный бот: запоминает обработчики и вызывает их по апдейту. */
function createFakeBot() {
  const commands = {};
  const callbacks = [];
  const textHandlers = [];
  const hears = new Map();
  return {
    command: (name, fn) => { commands[name] = fn; },
    hears: (text, fn) => { hears.set(text, fn); },
    /** Нажать кнопку главного меню (reply-клавиатура); шаблон — строка или RegExp, как в grammY. */
    async sendHears(ctx, text) {
      const fn = [...hears.entries()].find(([k]) => (k instanceof RegExp ? k.test(text) : k === text))?.[1];
      if (!fn) throw new Error(`Нет кнопки меню ${text}`);
      ctx.message = { text };
      await fn(ctx);
    },
    callbackQuery: (pattern, fn) => { callbacks.push({ pattern, fn }); },
    on: (filter, fn) => { if (filter === 'message:text') textHandlers.push(fn); },
    async sendCommand(ctx, name) { await commands[name](ctx); },
    async sendCallback(ctx, data) {
      for (const { pattern, fn } of callbacks) {
        const match = typeof pattern === 'string' ? (pattern === data ? [data] : null) : data.match(pattern);
        if (match) { ctx.match = match; return fn(ctx); }
      }
      throw new Error(`Нет обработчика для ${data}`);
    },
    async sendText(ctx, text) {
      ctx.message = { text };
      let i = 0;
      const next = async () => { const h = textHandlers[i++]; if (h) await h(ctx, next); };
      await next();
    }
  };
}

function createCtx(userId, lang = 'ru') {
  const out = { replies: [], edits: [], answers: [] };
  const ctx = {
    from: { id: userId, first_name: 'Тест', username: `u${userId}` },
    lang,
    t: (key, params) => translate(lang, key, params),
    // Каждый текст с parse_mode: HTML проверяется так, как его разбирает Telegram.
    reply: async (text, extra) => { assertTelegramHtml(text, extra); out.replies.push({ text, extra }); },
    editMessageText: async (text, extra) => { assertTelegramHtml(text, extra); out.edits.push({ text, extra }); },
    answerCallbackQuery: async (arg) => { out.answers.push(arg); },
    out
  };
  return ctx;
}

function buttons(extra) {
  return extra.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
}

describeDb('слой 1: экраны бота (PostgreSQL)', () => {
  let bot;

  let combat;
  let activity;
  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    bot = createFakeBot();
    const clock = createFakeClock();
    const movement = createMovementService({ database, clock });
    activity = createActivityService({ database, clock });
    combat = createCombatService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLifeHandlers(bot, { database, activity, combat, ...screen });
    const afk = createAfkService({ database, clock, movement, activity, combat });
    registerAfkHandlers(bot, { database, afk, ...screen });
    registerAdminHandlers(bot, { database, combat });
  });

  afterAll(async () => {
    await database.close();
  });

  test('/start: приветствие и просьба дать имя; имя сохраняется и показывается экран', async () => {
    const ctx = createCtx(2001);
    await bot.sendCommand(ctx, 'start');
    // Стартовое имя — случайное «Прилагательное Существительное 1234».
    expect(ctx.out.replies[0].text).toMatch(/<b>[А-ЯЁ][а-яё]+ [А-ЯЁ][а-яё]+ \d{4}<\/b>/);
    // Коротко: что это за игра и как начать (GDD §9.0).
    expect(ctx.out.replies[0].text).toContain('<b>Как начать:</b>');
    expect(ctx.out.replies[0].text).toContain('/help');
    expect(ctx.out.replies[1].text).toContain('имя слайма');

    await bot.sendText(ctx, '<b>');
    expect(ctx.out.replies[2].text).toContain('не подходит');

    // Приветствие приходит с постоянным главным меню, раздел «Слайм» отмечен 🔸; новичку — три кнопки,
    // карта и АФК откроются по шагам пути (GDD §9.4). Дальше путь пропущен — проверяем полные экраны.
    expect(ctx.out.replies[0].extra.reply_markup.keyboard[0].map((b) => b.text)).toEqual(['🔸🟢', '🔨', '🎒']);
    await database.transaction((db) => require('../../src/services/tutorialService').skip(db, 2001));
    await bot.sendText(ctx, 'Тягучик');
    expect(ctx.out.replies[3].text).toContain('Тягучик');
    const screen = ctx.out.replies[4];
    expect(screen.text).toContain('Тягучик');
    expect(buttons(screen.extra)).toEqual(expect.arrayContaining(['a:skills', 's:rename']));

    // Карта — отдельный раздел: адрес, стартовая зона, роза направлений.
    await bot.sendHears(ctx, '🗺');
    expect(ctx.out.replies[5].extra.reply_markup.keyboard[0][1].text).toBe('🔸🗺');
    const map = ctx.out.replies[6];
    expect(map.text).toContain('Срединные поля');
    expect(map.text).toContain('Стартовая зона');
    expect(buttons(map.extra)).toEqual(expect.arrayContaining(['s:mv:nw', 's:mv:e', 's:goto']));
    // На стрелках — эмодзи, ландшафт соседней клетки и время шага (или 🚫).
    const arrows = map.extra.reply_markup.inline_keyboard.flat().filter((b) => /^s:mv:/.test(b.callback_data));
    expect(arrows.find((b) => b.callback_data === 's:mv:w').text).toMatch(/^⬅️ /);
    expect(arrows.find((b) => b.callback_data === 's:mv:e').text).toMatch(/^➡️ /);
    for (const b of arrows) expect(b.text).toMatch(/^\S+ (🚫|\S.* \d+:\d\d$)/u);
    expect(arrows.some((b) => /(Поле|Луг|Роща|Пойма|Берег реки)/.test(b.text))).toBe(true);
  });

  test('повторный /start показывает экран, а не создаёт нового слайма', async () => {
    const ctx = createCtx(2001);
    await bot.sendCommand(ctx, 'start');
    expect(ctx.out.replies).toHaveLength(2); // эмодзи раздела с главным меню + экран
    expect(ctx.out.replies[1].text).toContain('Тягучик');
    const house = await players.getHouseByUser(database, 2001);
    expect(await players.listSlimesOfHouse(database, house.id)).toHaveLength(1);
  });

  test('/start с сайта (start=site_<страница>): новому игроку пишется источник, старому — нет (GDD §12.1)', async () => {
    const fresh = createCtx(2101);
    fresh.match = 'site_ru_hero';
    await bot.sendCommand(fresh, 'start');
    const u = await players.getUser(database, 2101);
    expect([u.acq_source, u.acq_slug]).toEqual(['site', 'ru_hero']);

    // Регрессия: обычный /start без параметра — источника нет; повторный /start по ссылке его не дописывает.
    const plain = createCtx(2102);
    await bot.sendCommand(plain, 'start');
    const again = createCtx(2102);
    again.match = 'site_en_final';
    await bot.sendCommand(again, 'start');
    const p = await players.getUser(database, 2102);
    expect([p.acq_source, p.acq_slug]).toEqual([null, null]);
    expect(await players.listSlimesOfHouse(database, (await players.getHouseByUser(database, 2102)).id)).toHaveLength(1);

    // Чужой параметр — без источника, игра стартует как обычно.
    const other = createCtx(2103);
    other.match = 'ads_tg1';
    await bot.sendCommand(other, 'start');
    expect((await players.getUser(database, 2103)).acq_source).toBeNull();
    expect(other.out.replies[0].text).toContain('<b>Как начать:</b>');
  });

  test('шаг кнопкой: слайм идёт, на экране «идёт» и кнопка «Стоп»; стоп — снова стоит', async () => {
    const ctx = createCtx(2001);
    const terrainAt = await world.loadTerrainMap(database);
    const user = await players.getUser(database, 2001);
    const slime = await players.getSlime(database, user.selected_slime_id);
    const hex = require('../../src/sim/hex');
    const dir = hex.DIRECTION_KEYS.find((d) => {
      const n = hex.neighbor(slime.q, slime.r, d);
      return terrainAt(n.q, n.r) && terrainAt(n.q, n.r) !== 'river';
    });

    await bot.sendCallback(ctx, `s:mv:${dir}`);
    expect(ctx.out.answers[0]).toBe('Пошли!');
    const moving = ctx.out.edits[0];
    // Шаг стрелкой: направление и таймер, а не имя территории, в которой слайм и так стоит.
    expect(moving.text).toMatch(/Шаг на [а-я-]+ . — ещё \d+:\d\d/);
    expect(buttons(moving.extra)).toContain('s:stop:map');
    // В пути: статус в рамке, как в Делах; стрелок нет.
    expect(moving.text).toMatch(/<blockquote><b>🚶 Шаг на [^<]+<\/b><\/blockquote>/);
    expect(buttons(moving.extra).some((b) => b.startsWith('s:mv:'))).toBe(false);

    await bot.sendCallback(ctx, 's:stop');
    expect(ctx.out.edits[1].text).toContain('Стоит на месте');
  });

  test('«Идти к…»: список территорий района; к стартовой зоне, когда мы в ней, — «уже здесь»', async () => {
    const ctx = createCtx(2001);
    await bot.sendCallback(ctx, 's:goto');
    const menu = buttons(ctx.out.edits[0].extra);
    expect(menu).toContain('s:goto:start');
    expect(menu.some((b) => /^s:goto:t:\d+$/.test(b))).toBe(true);

    await bot.sendCallback(ctx, 's:goto:start');
    expect(ctx.out.answers.pop()).toBe('Мы уже здесь.');
  });

  test('выход из стартовой зоны (GDD §15.5): в зоне — первый пункт «Идти к…», ведёт за край; вне зоны пункта нет', async () => {
    const ctx = createCtx(2001);
    const user = await players.getUser(database, 2001);
    const spawn = await world.getSpawnCell(database);
    await database.query("UPDATE slimes SET q = $2, r = $3, activity = NULL, activity_event_id = NULL WHERE id = $1", [user.selected_slime_id, spawn.q, spawn.r]);
    await bot.sendCallback(ctx, 's:goto');
    const kb = ctx.out.edits.at(-1).extra.reply_markup.inline_keyboard.flat();
    expect(kb[0].callback_data).toBe('s:goto:exit');
    expect(kb[0].text).toMatch(/^🌾 Выйти из стартовой зоны \(-?\d+, -?\d+\)$/);

    await bot.sendCallback(ctx, 's:goto:exit');
    expect(ctx.out.answers.pop()).toBe(ctx.t('move.started'));
    const slime = await players.getSlime(database, user.selected_slime_id);
    expect(slime.activity.type).toBe('move');
    const target = await world.getCellInfo(database, slime.activity.target.q, slime.activity.target.r);
    expect(target.is_starter_zone).toBe(false);
    expect(target.territory_id).toBeTruthy();
    expect(ctx.t('slime.goto_exit', coords.params(target))).toBe(kb[0].text);

    // Вне зоны — пункта нет; старая кнопка просто открывает карту.
    await database.query("UPDATE slimes SET q = $2, r = $3, activity = NULL, activity_event_id = NULL WHERE id = $1", [slime.id, target.q, target.r]);
    await bot.sendCallback(ctx, 's:goto');
    expect(buttons(ctx.out.edits.at(-1).extra)).not.toContain('s:goto:exit');
    await bot.sendCallback(ctx, 's:goto:exit');
    expect(ctx.out.answers.pop()).toBe('Ты уже вне стартовой зоны.');
    await database.query("UPDATE slimes SET q = $2, r = $3, activity = NULL, activity_event_id = NULL WHERE id = $1", [slime.id, spawn.q, spawn.r]);
  });

  test('чужой слайм на той же клетке виден в «Рядом»', async () => {
    const other = createCtx(2002, 'en');
    await bot.sendCommand(other, 'start');
    const me = createCtx(2001);
    await bot.sendCallback(me, 'm:map');
    const otherUser = await players.getUser(database, 2002);
    const otherSlime = await players.getSlime(database, otherUser.selected_slime_id);
    expect(otherSlime.name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+ \d{4}$/);
    expect(me.out.edits[0].text).toContain(otherSlime.name);
  });

  test('дальше имена платные (GDD §4.2): монеты — для следующих проверок', async () => {
    const house = await players.getHouseByUser(database, 2001);
    await require('../../src/repositories/treasury').add(database, house.id, 'coin_copper', 50);
  });

  test('имя уникально: занятое имя (в любом регистре) не дают, слайм остаётся со своим', async () => {
    const other = await players.getSlime(database, (await players.getUser(database, 2002)).selected_slime_id);
    const ctx = createCtx(2001);
    await bot.sendCallback(ctx, 's:rename');
    await bot.sendText(ctx, other.name.toUpperCase());
    expect(ctx.out.replies.pop().text).toContain('уже занято');
    const mine = await players.getSlime(database, (await players.getUser(database, 2001)).selected_slime_id);
    expect(mine.name).toBe('Тягучик');
    await bot.sendText(ctx, 'Тягучик');
  });

  test('ждём имя — текст игрока в группе не берётся, имя приходит только из лички (баг 2026-12-11)', async () => {
    const { privateTextMiddleware } = require('../../src/middlewares/privateText');
    const ctx = createCtx(2001);
    await bot.sendCallback(ctx, 's:rename');
    const sendVia = async (chatType, text) => {
      ctx.chat = { id: chatType === 'private' ? 2001 : -100, type: chatType };
      ctx.message = { text };
      await privateTextMiddleware(ctx, () => bot.sendText(ctx, text));
    };
    const repliesBefore = ctx.out.replies.length;
    await sendVia('supergroup', 'нифига экранный чтец спасибо');
    expect(ctx.out.replies.length).toBe(repliesBefore);
    let mine = await players.getSlime(database, (await players.getUser(database, 2001)).selected_slime_id);
    expect(mine.name).toBe('Тягучик');

    await sendVia('private', 'Липучка');
    expect(ctx.out.replies.pop().text).toContain('Липучка');
    mine = await players.getSlime(database, (await players.getUser(database, 2001)).selected_slime_id);
    expect(mine.name).toBe('Липучка');
    await bot.sendCallback(ctx, 's:rename');
    await sendVia('private', 'Тягучик');
    delete ctx.chat;
  });

  test('пять разделов главного меню: у каждого свой экран и подменю', async () => {
    const ctx = createCtx(2001);
    await bot.sendHears(ctx, '🟢');
    const slime = ctx.out.replies.pop();
    expect(slime.text).toMatch(/❤️ \d+\/\d+ · ⚡ \d+\/\d+ · 😴 \d+\/100 · 🍽 \d\/3/);
    expect(buttons(slime.extra)).toEqual(expect.arrayContaining(['a:skills', 's:rename', 'm:slime']));

    await bot.sendHears(ctx, '🔨');
    const work = ctx.out.replies.pop();
    // Шапка — с именем слайма, как у 🟢 и 🗺 (GDD §8.6 п. 1; пожелание игрока 2026-12-15).
    expect(work.text.split('\n')[0]).toMatch(/^🔨 <b>(\S+ )?Тягучик<\/b> — дела · /);
    expect(buttons(work.extra)).toEqual(expect.arrayContaining(['a:sleep', 'a:cook', 'm:work']));

    await bot.sendHears(ctx, '🎒');
    const things = ctx.out.replies.pop();
    expect(things.text.split('\n')[0]).toMatch(/^🎒 <b>(\S+ )?Тягучик<\/b> — инвентарь · \d/);
    expect(buttons(things.extra)).toEqual(expect.arrayContaining(['a:gear', 'm:items']));

    await bot.sendHears(ctx, '🧠');
    expect(ctx.out.replies.pop().text).toContain('АФК');

    // Повторное нажатие активной кнопки (с 🔸) — только экран, без смены клавиатуры.
    const before = ctx.out.replies.length;
    await bot.sendHears(ctx, '🔸🧠');
    expect(ctx.out.replies.length).toBe(before + 1);
  });

  test('отравление на кнопке «Съесть»: окно с видом и эффектом вместо «Ням!»; в сытости — занятый слот', async () => {
    const ctx = createCtx(2001);
    const user = await players.getUser(database, 2001);
    await database.query("UPDATE slimes SET food_slots = '[]' WHERE id = $1", [user.selected_slime_id]);
    await items.addToInventory(database, user.selected_slime_id, { typeKey: 'baked_mushrooms', quantity: 1, quality: 1 });
    const it = (await items.listInventory(database, user.selected_slime_id)).find((i) => i.type_key === 'baked_mushrooms');
    const orig = activity.eat;
    activity.eat = async () => {
      await database.query('UPDATE slimes SET food_slots = $2 WHERE id = $1',
        [user.selected_slime_id, JSON.stringify([{ food: 'baked_mushrooms', quality: 1, poison: 'visions', eaten_at: new Date().toISOString() }])]);
      return { food: 'baked_mushrooms', poison: 'visions' };
    };
    try {
      await bot.sendCallback(ctx, `a:eat:${it.id}`);
    } finally {
      activity.eat = orig;
    }
    const alert = ctx.out.answers.pop();
    expect(alert.show_alert).toBe(true);
    expect(alert.text).toContain('Грибные видения');
    expect(alert.text).toContain('выносливость на нуле');
    await bot.sendCallback(ctx, 'm:slime');
    expect(ctx.out.edits.at(-1).text).toContain('😵‍💫 Грибные видения (🍄 Печёные грибы ⚪): слот занят ещё');
    await database.query("UPDATE slimes SET food_slots = '[]' WHERE id = $1", [user.selected_slime_id]);
    await database.query("DELETE FROM items WHERE type_key = 'baked_mushrooms' AND container_id = $1", [user.selected_slime_id]);
  });

  test('спящему «Съесть» не предлагается, а старая кнопка отказывает (GDD §3.5.1)', async () => {
    const ctx = createCtx(2001);
    const user = await players.getUser(database, 2001);
    const id = user.selected_slime_id;
    await database.query("UPDATE slimes SET food_slots = '[]' WHERE id = $1", [id]);
    await items.addToInventory(database, id, { typeKey: 'berries', quantity: 2 });
    await bot.sendCallback(ctx, 'a:inv');
    const eat = buttons(ctx.out.edits.at(-1).extra).find((b) => b.startsWith('a:eat:'));
    expect(eat).toBeDefined(); // бодрствует — кнопка есть (регрессия)
    await database.query('UPDATE slimes SET activity = $2 WHERE id = $1',
      [id, JSON.stringify({ type: 'sleep', started_at: new Date().toISOString(), minutes: 300 })]);
    await bot.sendCallback(ctx, 'a:inv');
    const inv = ctx.out.edits.at(-1);
    expect(buttons(inv.extra).some((b) => b.startsWith('a:eat:'))).toBe(false);
    expect(inv.text).toContain('во сне не едят');
    await bot.sendCallback(ctx, eat);
    expect(ctx.out.answers.pop()).toMatchObject({ text: expect.stringContaining('спит'), show_alert: true });
    expect((await items.countByType(database, id)).berries).toBe(2);
    await database.query("UPDATE slimes SET activity = NULL, food_slots = '[]' WHERE id = $1", [id]);
    await database.query("DELETE FROM items WHERE container_type = 'slime' AND container_id = $1 AND type_key = 'berries'", [id]);
  });

  test('«Действия» — ресурсы ландшафта и сон; «Инвентарь» — еда с кнопкой «Съесть»', async () => {
    const ctx = createCtx(2001);
    await bot.sendCallback(ctx, 'a:menu');
    const menu = buttons(ctx.out.edits[0].extra);
    expect(menu).toContain('a:sleep');

    const user = await players.getUser(database, 2001);
    await items.addToInventory(database, user.selected_slime_id, { typeKey: 'berries', quantity: 3 });
    await bot.sendCallback(ctx, 'a:inv');
    const inv = ctx.out.edits[1];
    expect(inv.text).toContain('Ягоды ×3');
    const eat = buttons(inv.extra).find((b) => b.startsWith('a:eat:'));
    await bot.sendCallback(ctx, eat);
    expect(ctx.out.answers.pop()).toBe('Ням!');
    expect(ctx.out.edits[2].text).toContain('Ягоды ×2');
    // Ягоды ещё действуют — «Съесть» их больше не предлагает, а говорит, почему. Еда идёт в
    // реальном времени, а часы теста — фальшивые: ставим «съедено сейчас».
    await database.query(`UPDATE slimes SET food_slots = jsonb_build_array(jsonb_build_object('food', 'berries', 'eaten_at', $2::text))
      WHERE id = $1`, [user.selected_slime_id, new Date().toISOString()]);
    await bot.sendCallback(ctx, 'a:inv');
    const after = ctx.out.edits.at(-1);
    const eatIds = buttons(after.extra).filter((b) => b.startsWith('a:eat:'));
    expect(eatIds).not.toContain(eat);
    expect(after.text).toContain('Ещё действует — не съесть: 🫐');
    expect(after.text).toContain('ниже 50 %');

    // Две стопки одной еды (разное качество) — одна кнопка.
    await items.addToInventory(database, user.selected_slime_id, { typeKey: 'fried_meat', quantity: 1, quality: 1 });
    await items.addToInventory(database, user.selected_slime_id, { typeKey: 'fried_meat', quantity: 1, quality: 3 });
    await bot.sendCallback(ctx, 'a:inv');
    const inv2 = ctx.out.edits.at(-1);
    const mush = inv2.extra.reply_markup.inline_keyboard.flat().filter((b) => /^a:eat:/.test(b.callback_data) && b.text.includes('Жареное мясо'));
    expect(mush).toHaveLength(1);
    // Кнопка — у лучшей стопки (🔵, не ⚪); съеденное помнит качество, сытость показывает бонус.
    expect(mush[0].text).toContain('🔵');
    const best = (await items.listInventory(database, user.selected_slime_id)).find((i) => i.type_key === 'fried_meat' && i.quality === 3);
    expect(mush[0].callback_data).toBe(`a:eat:${best.id}`);
    await database.query("UPDATE slimes SET food_slots = '[]' WHERE id = $1", [user.selected_slime_id]);
    await bot.sendCallback(ctx, mush[0].callback_data);
    const fed = await players.getSlime(database, user.selected_slime_id);
    expect(fed.food_slots[0]).toMatchObject({ food: 'fried_meat', quality: 3 });
    await database.query("DELETE FROM items WHERE container_type = 'slime' AND container_id = $1 AND type_key = 'fried_meat'", [user.selected_slime_id]);
  });

  test('путь в другую территорию показывает её имя; путь внутри своей — клетку', async () => {
    const ctx = createCtx(2001);
    const user = await players.getUser(database, 2001);
    const slime = await players.getSlime(database, user.selected_slime_id);
    const cell = await world.getCellInfo(database, slime.q, slime.r);
    const others = (await world.listTerritoriesOfDistrict(database, cell.district_id))
      .filter((t) => t.id !== cell.territory_id);
    await bot.sendCallback(ctx, `s:goto:t:${others[0].id}`);
    expect(ctx.out.edits.pop().text).toContain(`Идёт в «${others[0].name_ru}»`);
    await bot.sendCallback(ctx, 's:stop');

    const { rows } = await database.query(
      'SELECT q, r FROM cells WHERE territory_id = $1 AND NOT (q = $2 AND r = $3) LIMIT 1',
      [cell.territory_id, slime.q, slime.r]
    );
    const movement = createMovementService({ database, clock: createFakeClock() });
    await movement.startMove(slime.id, rows[0]);
    await bot.sendCommand(ctx, 'slime');
    expect(ctx.out.replies.pop().text).toContain(`Идёт к клетке (${require('../../src/sim/coords').text(rows[0])})`);
    await movement.stop(slime.id);
  });

  test('на лугу в «Делах» есть охота: дичь есть — бой сразу; «Дела» в бою — без кнопок других дел, статус в рамке', async () => {
    const ctx = createCtx(2001);
    const user = await players.getUser(database, 2001);
    const { rows: [m] } = await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE c.terrain = 'meadow' AND t.is_starter_zone LIMIT 1`);
    await database.query('UPDATE slimes SET q = $2, r = $3, activity = NULL, activity_event_id = NULL WHERE id = $1',
      [user.selected_slime_id, m.q, m.r]);
    await bot.sendCallback(ctx, 'a:menu');
    expect(buttons(ctx.out.edits.pop().extra)).toContain('a:hunt');
    await bot.sendCallback(ctx, 'a:hunt');
    expect(ctx.out.answers.pop()).toContain('Зверь нашёлся сразу');
    const work = ctx.out.edits.pop();
    expect(work.text).toMatch(/<blockquote><b>⚔️ В бою: .+<\/b><\/blockquote>/);
    expect(buttons(work.extra)).toEqual(expect.arrayContaining(['f:view', 'm:work']));
    expect(buttons(work.extra).some((b) => /^a:(g:|hunt|sleep|cook)/.test(b))).toBe(false); // других дел нет
    expect((await players.getSlime(database, user.selected_slime_id)).activity).toMatchObject({ type: 'fight' });
    await bot.sendCallback(ctx, 'f:view');
    const fight = ctx.out.replies.pop() || ctx.out.edits.pop();
    expect(fight.text).toContain('раунд 1');
    expect(fight.text).toMatch(/⚡ \d+\/\d+/); // «Вернуться к бою» — с выносливостью (проверка стенда 2026-12-18)
    expect(buttons(fight.extra)).toEqual(['f:melee', 'f:ranged', 'f:block', 'f:flee']);
    // Без сил — подсказка «только блок» и на этом экране.
    await database.query('UPDATE slimes SET stamina = 0, stamina_at = now() WHERE id = $1', [user.selected_slime_id]);
    await bot.sendCallback(ctx, 'f:view');
    const tired = ctx.out.replies.pop() || ctx.out.edits.pop();
    expect(tired.text).toContain('⚡ 0/');
    expect(tired.text).toContain('Сил на удар нет');
    await bot.sendCallback(ctx, 'f:flee');
    expect(ctx.out.edits.length).toBeGreaterThan(0);
  });

  test('что делает слайм — во всех пяти разделах с переключателем: занят — в рамке, без дела — строкой', async () => {
    const ctx = createCtx(2001);
    const user = await players.getUser(database, 2001);
    const id = user.selected_slime_id;
    const shot = async (section) => {
      await bot.sendCallback(ctx, `m:${section}`);
      return (ctx.out.edits.pop() || ctx.out.replies.pop()).text;
    };
    await database.query('UPDATE slimes SET activity = $2, activity_event_id = NULL WHERE id = $1',
      [id, JSON.stringify({ type: 'sleep', started_at: new Date().toISOString(), minutes: 300 })]);
    for (const section of ['slime', 'map', 'work', 'items', 'afk']) {
      expect([section, await shot(section)]).toEqual([section, expect.stringMatching(/<blockquote><b>💤 Спит где придётся — ещё (4:59:\d\d|5:00:00)<\/b><\/blockquote>/)]);
    }
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [id]);
    const idle = translate('ru', 'slime.idle');
    for (const section of ['slime', 'map', 'work', 'items', 'afk']) {
      const text = await shot(section);
      expect([section, text.includes(idle), text.includes('<blockquote>')]).toEqual([section, true, false]);
    }
  });

  test('«Дела» во время сбора и перехода: статус в рамке, кнопок других дел нет — только «Стоп», «Земля» и «Обновить»', async () => {
    const ctx = createCtx(2001);
    const user = await players.getUser(database, 2001);
    const id = user.selected_slime_id;
    await database.query("UPDATE slimes SET activity = NULL, activity_event_id = NULL, state = 'alive', fatigue = 0 WHERE id = $1", [id]);
    const screen = async () => { await bot.sendCallback(ctx, 'm:work'); return ctx.out.edits.pop() || ctx.out.replies.pop(); };
    const idle = await screen();
    expect(idle.text).not.toContain('<blockquote>');
    expect(buttons(idle.extra).some((x) => x.startsWith('a:g:'))).toBe(true);
    // Сбор идёт (часы тестового сервиса — зима, поэтому занятие задаём напрямую).
    await database.query('UPDATE slimes SET activity = $2 WHERE id = $1', [id, JSON.stringify({ type: 'gather', resource: 'herbs', minutes: 5, started_at: new Date().toISOString() })]);
    const busy = await screen();
    expect(busy.text).toMatch(/<blockquote><b>🧺 Собирает: .+<\/b><\/blockquote>/);
    expect(buttons(busy.extra).filter((b) => !b.startsWith('m:work@'))).toEqual(['s:stop:work', 'l:open', 'm:work']);
    // И на экране АФК — тот же статус в рамке.
    await bot.sendCallback(ctx, 'm:afk');
    expect((ctx.out.edits.pop() || ctx.out.replies.pop()).text).toMatch(/<blockquote><b>🧺 Собирает: .+<\/b><\/blockquote>/);
    await bot.sendCallback(ctx, 's:stop:work');
    // Переход — тоже в рамке.
    const slime = await players.getSlime(database, id);
    await database.query('UPDATE slimes SET activity = $2 WHERE id = $1', [id, JSON.stringify({ type: 'move', dir: 'e', path: [{ q: slime.q + 1, r: slime.r }], step: 0, next_at: new Date(Date.now() + 600000).toISOString() })]);
    const moving = await screen();
    expect(moving.text).toMatch(/<blockquote><b>🚶 .+<\/b><\/blockquote>/);
    expect(buttons(moving.extra).some((b) => b.startsWith('a:g:'))).toBe(false);
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [id]);
  });

  test('сообщение «не нашёл зверя»: причина, «Скрытность» и кнопка «Искать снова»', () => {
    const { renderMessage, renderButtons } = require('../../src/worker/sender');
    const payload = {
      key: 'hunt.miss_sneaked', params: { name: 'Воин' },
      keys: { reason: 'hunt.reason_depleted', boss: 'monster.pack_leader' }, buttons: [{ key: 'hunt.btn_again', data: 'a:hunt' }]
    };
    const text = renderMessage(payload, 'ru');
    expect(text).toContain('Воин прокрался мимо');
    expect(text).toContain('«Скрытность» растёт');
    expect(text).toContain('Зверя не нашёл: дичь на этой территории выбита');
    expect(renderButtons(payload, 'ru').inline_keyboard.flat()).toEqual([expect.objectContaining({ text: '🏹 Искать снова', callback_data: 'a:hunt' })]);
  });

  test('«Снаряжение»: надетое по наборам, снять; из инвентаря — надеть', async () => {
    const ctx = createCtx(2001);
    const user = await players.getUser(database, 2001);
    const slime = await players.getSlime(database, user.selected_slime_id);
    if (slime.activity?.type === 'fight') await database.query('UPDATE slimes SET activity = NULL WHERE id = $1', [slime.id]);
    await items.addGear(database, slime.id, { typeKey: 'club', durability: 40 });
    await bot.sendCallback(ctx, 'a:inv');
    const bag = ctx.out.edits.pop();
    expect(bag.text).toContain('🏏 Дубина'); // в сумке у вещи написано, что она даёт (GDD §3.13.1)
    expect(bag.text).toContain('— Натиск +3,75');
    const eq = buttons(bag.extra).find((b) => b.startsWith('a:eq:'));
    await bot.sendCallback(ctx, eq);
    const gear = ctx.out.edits.pop();
    expect(gear.text).toContain('Оружие: 🏏 Дубина 🔵 (40/60) — Натиск +3,75'); // что даёт вещь (GDD §3.13.1)
    await bot.sendCallback(ctx, 'a:uq:weapon');
    expect(ctx.out.edits.pop().text).not.toContain('Дубина');
  });

  test('«Ремесло»: рецепты сгруппированы по навыку с практикой и освоением', async () => {
    const ctx = createCtx(2001);
    await bot.sendCallback(ctx, 'a:cook');
    const text = ctx.out.edits.pop().text;
    expect(text).toMatch(/📜 <b>Кулинария<\/b> — [\d.]+\/\d+ · (освоение \d\/5|освоен ✅)/);
    expect(text).toContain('<b>Плотничество</b>');
    expect(text).toContain('<b>Выделка</b>');
    // Рецепт стоит под своим навыком: дубина — после заголовка «Плотничество», до «Выделки».
    expect(text.indexOf('Дубина')).toBeGreaterThan(text.indexOf('<b>Плотничество</b>'));
    expect(text.indexOf('Дубина')).toBeLessThan(text.indexOf('<b>Выделка</b>'));
  });

  test('🧠 АФК: заготовка, мастер шага, освоение, включение, реакции', async () => {
    process.env.INSPIRATION_MODE = 'test';
    const ctx = createCtx(2003);
    await bot.sendCommand(ctx, 'start');
    // Путь новичка пропущен: здесь проверяется полный экран АФК (поэтапное открытие — tutorial.test.js).
    await database.transaction((db) => require('../../src/services/tutorialService').skip(db, 2003));
    require('../../src/middlewares/tutorial').attachTutorial(ctx, { skipped: 'test' });
    const user = await players.getUser(database, 2003);
    const slimeId = user.selected_slime_id;

    await bot.sendHears(ctx, '🧠');
    const section = ctx.out.replies.pop();
    expect(section.text).toContain('ждёт команд');
    expect(buttons(section.extra)).toEqual(expect.arrayContaining(['k:on', 'k:add', 'k:r']));

    // Включить без сценариев нельзя.
    await bot.sendCallback(ctx, 'k:on');
    expect(ctx.out.answers.pop().text).toContain('хотя бы один');

    // Заготовка «Собирать» — ресурс клетки слайма, а не всегда ягоды → экран сценария.
    const me = await players.getSlime(database, slimeId);
    const here = require('../../src/sim/gathering').gatherablesAt((await world.getCellInfo(database, me.q, me.r)).terrain)[0];
    const hereName = require('../../src/locales').translate('ru', `item.${here}`);
    await bot.sendCallback(ctx, 'k:add');
    expect(buttons(ctx.out.edits.at(-1).extra)[0]).toBe('k:p:own');
    await bot.sendCallback(ctx, 'k:p:forage_eat');
    let screen = ctx.out.edits.pop();
    expect(screen.text).toContain(`🧺 Собирать: ${hereName}`);
    expect(screen.text).toContain(`Добывать: ${hereName} — пока в инвентаре меньше 20 🔒`);
    const sid = buttons(screen.extra).find((b) => b.startsWith('k:en:')).slice(5);

    // Неосвоенный шаг не даёт включить сценарий.
    await bot.sendCallback(ctx, `k:en:${sid}`);
    expect(ctx.out.answers.pop().text).toContain('освой вручную: Собирательство');

    // Мастер: добавить шаг «Добывать травы 5 раз».
    await bot.sendCallback(ctx, `k:as:${sid}`);
    await bot.sendCallback(ctx, `k:at:${sid}:gather`);
    await bot.sendCallback(ctx, `k:ar:${sid}:herbs`);
    const untilScreen = ctx.out.edits.at(-1);
    expect(untilScreen.text).toContain('Сейчас в сумку влезет всего');
    const untilLabels = untilScreen.extra.reply_markup.inline_keyboard.flat().map((b) => b.text);
    expect(untilLabels).toEqual(expect.arrayContaining(['🎒 до 20 шт', '🔁 5 раз', '🎒 Пока сумка не заполнится']));
    // Кнопки «до N» и «N раз» стоят по три в ряд — подпись короткая, чтобы не обрезалась.
    for (const l of untilLabels.filter((x) => /до \d+ шт|\d+ раз/.test(x))) expect(l.length).toBeLessThanOrEqual(12);
    await bot.sendCallback(ctx, `k:au:${sid}:herbs:t5`);
    screen = ctx.out.edits.pop();
    expect(screen.text).toContain('2. 🧺 Добывать: 🌿 Травы — 5 раз');

    // Освоили собирательство — сценарий включается, АФК тоже.
    await items.saveSkill(database, slimeId, 'foraging', { practice: 5, manual_successes: 5, mastered_at: new Date() }, new Date());
    await bot.sendCallback(ctx, `k:en:${sid}`);
    expect(ctx.out.edits.pop().text).toContain('✅');
    await bot.sendCallback(ctx, 'k:on');
    expect(ctx.out.answers.pop()).toContain('АФК включён');
    expect(ctx.out.edits.pop().text).toContain('живёт сам');
    expect((await players.getSlime(database, slimeId)).afk).toBe(true);

    // Реакции: порог здоровья меняется по кругу.
    await bot.sendCallback(ctx, 'k:r');
    expect(ctx.out.edits.pop().text).toContain('Здоровье ниже 30 %');
    await bot.sendCallback(ctx, 'k:rh');
    expect(ctx.out.edits.pop().text).toContain('Здоровье ниже 50 %');

    await bot.sendCallback(ctx, 'k:off');
    delete process.env.INSPIRATION_MODE;
  });

  test('🧠 «➕»: видно, что уже освоено; еду готовят, а не мастерят', async () => {
    const ctx = createCtx(2004);
    await bot.sendCommand(ctx, 'start');
    const slimeId = (await players.getUser(database, 2004)).selected_slime_id;
    await items.saveSkill(database, slimeId, 'cooking', { practice: 5, manual_successes: 5, mastered_at: new Date() }, new Date());

    // Заготовки: «Готовить» доступна (кулинария освоена), «Собирать» — нет.
    await bot.sendCallback(ctx, 'k:add');
    let screen = ctx.out.edits.pop();
    expect(screen.text).toContain('Уже освоено: Кулинария');
    const labels = screen.extra.reply_markup.inline_keyboard.flat().map((b) => b.text);
    expect(labels).toContain('✅ 🍳 Готовить, пока есть материалы');
    expect(labels.some((l) => l.includes('🧺 Собирать: '))).toBe(false); // закрытые — под «Ещё не открыто»
    expect(labels.some((l) => l.startsWith('🔒 Ещё не открыто'))).toBe(true);

    // Свой сценарий: пустой — и сразу мастер первого шага.
    await bot.sendCallback(ctx, 'k:p:own');
    const wizard = ctx.out.edits.pop();
    const own = buttons(wizard.extra).find((b) => b.startsWith('k:at:')).split(':')[2];
    expect(buttons(wizard.extra)).toEqual(expect.arrayContaining([`k:at:${own}:gather`, `k:at:${own}:go`]));
    const ownSc = behaviorSim.normalizeBehavior((await players.getSlime(database, slimeId)).behavior).scenarios.find((x) => x.id === own);
    expect(ownSc).toMatchObject({ name: 'Мой сценарий 1', steps: [] });

    // Шаг «стройка»: выбрать стройку рода → «сдать и строить» → три шага, «идти» — первым.
    const landService = require('../../src/services/landService');
    const site = await database.transaction(async (db) => landService.startSite(db, await players.getSlime(db, slimeId), 'hut'));
    await bot.sendCallback(ctx, `k:at:${own}:site`);
    expect(buttons(ctx.out.edits.at(-1).extra)).toEqual(expect.arrayContaining([`k:lsi:${own}:${site.id}`, `k:ldl:${own}`]));
    await bot.sendCallback(ctx, `k:lsi:${own}:${site.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain(`k:lsa:${own}:${site.id}:db`);
    await bot.sendCallback(ctx, `k:lsa:${own}:${site.id}:db`);
    const withSite = behaviorSim.normalizeBehavior((await players.getSlime(database, slimeId)).behavior).scenarios.find((x) => x.id === own);
    expect(withSite.steps).toEqual([{ type: 'go', target: { kind: 'building', id: Number(site.id) } }, { type: 'deliver' }, { type: 'build' }]);
    expect(ctx.out.edits.at(-1).text).toContain('Шалаш');

    // Шаг «Идти» в АФК — тот же список, что «🧭 Идти к…» на карте, у всех пунктов координаты.
    await bot.sendCallback(ctx, `k:at:${own}:go`);
    const afkGo = ctx.out.edits.at(-1).extra.reply_markup.inline_keyboard.flat();
    await bot.sendCallback(ctx, 's:goto');
    const mapGo = ctx.out.edits.at(-1).extra.reply_markup.inline_keyboard.flat();
    // «Выйти из стартовой зоны» — только в ручном «Идти к…», в АФК его нет (GDD §15.5).
    const shared = mapGo.filter((b) => b.callback_data.startsWith('s:goto:') && b.callback_data !== 's:goto:exit').map((b) => b.text);
    expect(afkGo.map((b) => b.text)).toEqual(expect.arrayContaining(shared));
    expect(afkGo.find((b) => b.callback_data === `k:ag:${own}:b${site.id}`).text).toContain(`(${require('../../src/sim/coords').text(site)})`);
    for (const label of shared) expect(label).toMatch(/\(-?\d+, -?\d+\)/);

    await bot.sendCallback(ctx, 'k:p:craft_all');
    screen = ctx.out.edits.pop();
    expect(screen.text).toContain('🍳 Готовить: 🫓 Лепёшка');
    expect(screen.text).not.toContain('Мастерить');
    const sid = buttons(screen.extra).find((b) => b.startsWith('k:en:')).slice(5);

    // Мастер шага: виды с освоенным — ✅; в «Готовить» — только еда, освоенное — сверху.
    await bot.sendCallback(ctx, `k:as:${sid}`);
    const types = ctx.out.edits.pop().extra.reply_markup.inline_keyboard.flat().map((b) => b.text);
    expect(types).toEqual(expect.arrayContaining(['✅ 🍳 Готовить', '🔒 🔨 Мастерить', '🔒 🧺 Добывать']));
    await bot.sendCallback(ctx, `k:at:${sid}:cook`);
    const cook = ctx.out.edits.pop().extra.reply_markup.inline_keyboard.flat().map((b) => b.text);
    expect(cook[0]).toBe('✅ 🍄 Печёные грибы');
    expect(cook).toContain('✅ 🍖 Жареное мясо');
    expect(cook.join()).not.toContain('Дубина');
    await bot.sendCallback(ctx, `k:at:${sid}:craft`);
    const craft = ctx.out.edits.pop().extra.reply_markup.inline_keyboard.flat().map((b) => b.text);
    expect(craft).toContain('🔒 🏏 Дубина');
    expect(craft.join()).not.toContain('монета'); // чеканки пока нет (GDD §4.1)
  });
  test('кнопка уведомления помнит слайма (GDD §8.6): выбран A, нажата кнопка про B — выбран B, действие с B, «Выбран …»', async () => {
    const { slimeTagMiddleware } = require('../../src/middlewares/slime-tag');
    const events = require('../../src/repositories/events');
    const user = await players.getUser(database, 2001);
    const a = await players.getSlime(database, user.selected_slime_id);
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [a.id]);
    const b = await players.createSlime(database, { houseId: a.house_id, name: 'Лесник Тест', q: a.q, r: a.r });
    await database.query("UPDATE slimes SET emoji = '🪵' WHERE id = $1", [b.id]);
    // Уведомление о B: имя со значком, кнопки с меткой B.
    await database.query('DELETE FROM outbox');
    await events.enqueueMessage(database, { chatId: 2001, payload: { key: 'afk.stopped_hp', slimeId: b.id, params: { name: b.name }, buttons: [{ key: 'afk.btn_open', data: 'm:afk' }] } });
    const { rows: [m] } = await database.query('SELECT payload FROM outbox');
    expect(m.payload.params.name).toBe('🪵 Лесник Тест');
    expect(m.payload.buttons[0].data).toBe(`m:afk@${b.id}`);

    // Нажатие: перехватчик выбирает B, обычный обработчик открывает АФК — уже B.
    const press = async (data) => {
      const ctx = createCtx(2001);
      ctx.callbackQuery = { data, message: {} };
      await slimeTagMiddleware({ database })(ctx, () => bot.sendCallback(ctx, ctx.callbackQuery.data));
      return ctx;
    };
    const ctx = await press(`m:afk@${b.id}`);
    expect((await players.getUser(database, 2001)).selected_slime_id).toBe(b.id);
    const shown = ctx.out.edits.at(-1) || ctx.out.replies.at(-1);
    expect(shown.text).toContain('Лесник Тест');
    expect(ctx.out.answers.some((x) => String(x?.text ?? x).includes('Выбран 🪵 Лесник Тест'))).toBe(true);

    // Ход боя из сообщения о A, когда выбран B, — уходит A (A не в бою — честный отказ про A, а не удар B).
    await database.query('UPDATE slimes SET activity = NULL WHERE id = $1', [b.id]);
    const fight = await press(`f:melee@${a.id}`);
    expect((await players.getUser(database, 2001)).selected_slime_id).toBe(a.id);
    expect(fight.out.answers.at(-1)).toBeTruthy();

    // Переключатель на экранах: ряд значков рода, текущий — «▸», кнопка — тот же раздел у другого.
    const sw = await press('m:map');
    const top = (sw.out.edits.at(-1) || sw.out.replies.at(-1)).extra.reply_markup.inline_keyboard[0];
    expect(top.map((x) => x.callback_data)).toEqual(expect.arrayContaining([`m:map@${a.id}`, `m:map@${b.id}`]));
    expect(top.find((x) => x.callback_data === `m:map@${a.id}`).text.startsWith('▸')).toBe(true);
    // Выбранный — зелёной кнопкой (Bot API 9.4), остальные — обычные.
    expect(top.find((x) => x.callback_data === `m:map@${a.id}`).style).toBe('success');
    expect(top.find((x) => x.callback_data === `m:map@${b.id}`).style).toBeUndefined();
    expect(top.find((x) => x.callback_data === `m:map@${b.id}`).text).toContain('🪵');
    // Отметка состояния (GDD §8.6 п. 4, пожелание игрока 2026-12-14) — после «·» (2026-12-15): B без дела — «😌», спит — «💤».
    expect(top.find((x) => x.callback_data === `m:map@${b.id}`).text).toBe('🪵·😌');
    await database.query("UPDATE slimes SET activity = $2 WHERE id = $1", [b.id, { type: 'sleep', started_at: new Date().toISOString(), minutes: 60 }]);
    const slept = await press('m:map');
    const top2 = (slept.out.edits.at(-1) || slept.out.replies.at(-1)).extra.reply_markup.inline_keyboard[0];
    expect(top2.find((x) => x.callback_data === `m:map@${b.id}`).text).toBe('🪵·💤');
    // АФК и самоиграйка (GDD §8.6 п. 4, пожелание владельца 2026-12-15): в АФК занят — «🧠»,
    // в АФК стоит без занятия — «😌», в самоиграйке — «🌀».
    const mark = async () => {
      const r = await press('m:map');
      return (r.out.edits.at(-1) || r.out.replies.at(-1)).extra.reply_markup.inline_keyboard[0].find((x) => x.callback_data === `m:map@${b.id}`).text;
    };
    await database.query("UPDATE slimes SET afk = true, activity = $2 WHERE id = $1", [b.id, { type: 'gather', started_at: new Date().toISOString() }]);
    expect(await mark()).toBe('🪵·🧠🧺');
    await database.query('UPDATE slimes SET activity = NULL WHERE id = $1', [b.id]);
    expect(await mark()).toBe('🪵·😌');
    await database.query("UPDATE slimes SET afk = false, autoplay_since = now(), activity = $2 WHERE id = $1", [b.id, { type: 'move', started_at: new Date().toISOString() }]);
    expect(await mark()).toBe('🪵·🌀🚶');
    await database.query('UPDATE slimes SET autoplay_since = NULL WHERE id = $1', [b.id]);
    // В пути руками игрока — «🚶» (пожелание игрока 2026-12-15).
    expect(await mark()).toBe('🪵·🚶');
    // Ручное дело — без режима, только занятие (пожелание владельца 2026-12-26).
    await database.query("UPDATE slimes SET activity = $2 WHERE id = $1", [b.id, { type: 'gather', started_at: new Date().toISOString() }]);
    expect(await mark()).toBe('🪵·🧺');
    // На смене — «💼», в том числе в АФК (пожелание владельца 2026-12-16).
    await database.query('UPDATE slimes SET afk = true, activity = $2 WHERE id = $1', [b.id, { type: 'shift', started_at: new Date().toISOString(), round: 0, rounds: 4, minutes: 20 }]);
    expect(await mark()).toBe('🪵·💼');
    await database.query('UPDATE slimes SET afk = false WHERE id = $1', [b.id]);
    await database.query('UPDATE slimes SET activity = NULL WHERE id = $1', [b.id]);
    await press(`m:map@${b.id}`);
    expect((await players.getUser(database, 2001)).selected_slime_id).toBe(b.id);
    // Сводка: по кнопке на каждого слайма из записей.
    const { digestButtons } = require('../../src/services/digestService');
    const btns = digestButtons([a, { ...b, emoji: '🪵' }], [{ slime_id: a.id }, { slime_id: b.id }]);
    expect(btns.map((x) => x.data)).toEqual([`s:open@${a.id}`, `s:open@${b.id}`, 'n:new']);
    expect(btns[1].text).toBe('🟢 🪵 Лесник Тест');
    await players.setSelectedSlime(database, 2001, a.id);

    // Чужой слайм — отказ, выбор не меняется.
    const other = await require('../../src/services/playerService').ensurePlayer(database, { userId: 2999, firstName: 'O', language: 'ru' });
    const foreign = await press(`s:open@${other.slime.id}`);
    expect(foreign.out.answers.at(-1)).toMatchObject({ show_alert: true });
    expect((await players.getUser(database, 2001)).selected_slime_id).toBe(a.id);
    await database.query('DELETE FROM slimes WHERE id = $1', [b.id]);
  });

  test('🎭 Характер — в справочнике: на экране слайма только строка, кнопки нет; старая кнопка ведёт в справочник', async () => {
    const ctx = createCtx(2001);
    await bot.sendCallback(ctx, 's:open');
    const screen = ctx.out.edits.at(-1) || ctx.out.replies.at(-1);
    expect(screen.text).toMatch(/🎭 Характер: /);
    expect(buttons(screen.extra)).not.toContain('s:tm');
    await bot.sendCallback(ctx, 's:tm');
    const shown = ctx.out.edits.at(-1) || ctx.out.replies.at(-1);
    expect(shown.text).toContain('травяным чаем');
    expect(shown.text).toContain('Менестрель');
    expect(buttons(shown.extra)).toContain('g:o');
  });

  test('миграция 0040: случайный характер из списка кода (на тот день — восемь; Трусливый охотник — позже)', () => {
    const sql = require('fs').readFileSync(require('path').join(__dirname, '../../sql/migrations/0040_random_temperaments.sql'), 'utf8');
    const keys = sql.match(/ARRAY\[([^\]]+)\]/)[1].match(/'([a-z]+)'/g).map((x) => x.slice(1, -1));
    expect(require('../../src/constants/autoplay').TEMPERAMENT_KEYS).toEqual(expect.arrayContaining(keys));
    expect(sql).toContain(`random() * ${keys.length}`);
  });

  test('🐌 Перегруз виден в 🟢 Слайме и 🔨 Делах (GDD §3.13.2); без перегруза — нет строки', async () => {
    const { rows: [slime] } = await database.query(
      'SELECT s.id FROM slimes s JOIN users u ON u.selected_slime_id = s.id WHERE u.user_id = 2001');
    const shown = async (data) => {
      const ctx = createCtx(2001);
      await bot.sendCallback(ctx, data);
      return (ctx.out.edits.at(-1) || ctx.out.replies.at(-1)).text;
    };
    await database.query("UPDATE slimes SET activity = NULL, activity_event_id = NULL, state = 'alive' WHERE id = $1", [slime.id]);
    expect(await shown('m:slime')).not.toContain('Перегруз');
    await items.addToInventory(database, slime.id, { typeKey: 'stone', quantity: 20 }); // 60 кг
    expect(await shown('m:slime')).toContain('🐌 <b>Перегруз</b>');
    expect(await shown('m:work')).toContain('🐌 <b>Перегруз</b>');
    await database.query("DELETE FROM items WHERE container_id = $1 AND type_key = 'stone'", [slime.id]);
  });

  test('англоязычный клиент Telegram (en-US): слайм рождается с английским именем, приветствие на английском', async () => {
    const ctx = createCtx(2005);
    ctx.from.language_code = 'en-US';
    await localeMiddleware(ctx, async () => {});
    expect(ctx.lang).toBe('en');
    await bot.sendCommand(ctx, 'start');
    const slime = await players.getSlime(database, (await players.getUser(database, 2005)).selected_slime_id);
    expect(slime.name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+ [1-9]\d{3}$/);
    expect(ctx.out.replies[0].text).toContain(`the slime <b>${slime.name}</b> appeared`);
  });

  test('/admin_starter: свободный слайм — в центр стартовой зоны (повтор — то же); занятый — отказ; аргумент — синтаксис; не админу — тишина', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2005';
    const admin = createCtx(2005);
    const id = (await players.getUser(database, 2005)).selected_slime_id;
    const spawn = await world.getSpawnCell(database);
    const far = (await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND c.terrain = 'meadow' LIMIT 1`)).rows[0];
    await database.query('UPDATE slimes SET q = $2, r = $3, activity = NULL, activity_event_id = NULL WHERE id = $1', [id, far.q, far.r]);

    admin.match = '';
    for (let i = 0; i < 2; i++) {
      await bot.sendCommand(admin, 'admin_starter');
      expect(admin.out.replies.pop().text).toBe(`🛡 Слайм в центре стартовой зоны — клетка ${coords.text(spawn)}.`);
      const s = await players.getSlime(database, id);
      expect([s.q, s.r]).toEqual([spawn.q, spawn.r]);
    }

    admin.match = 'x';
    await bot.sendCommand(admin, 'admin_starter');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_starter');

    await database.query(`UPDATE slimes SET q = $2, r = $3, activity = '{"type":"sleep","started_at":"2026-01-01T00:00:00Z","minutes":60}' WHERE id = $1`, [id, far.q, far.r]);
    admin.match = '';
    await bot.sendCommand(admin, 'admin_starter');
    expect(admin.out.replies.pop().text).toContain('Слайм занят');
    expect((await players.getSlime(database, id)).q).toBe(far.q);
    await database.query('UPDATE slimes SET activity = NULL WHERE id = $1', [id]);

    const stranger = createCtx(2001);
    const before = await players.getSlime(database, (await players.getUser(database, 2001)).selected_slime_id);
    stranger.match = '';
    await bot.sendCommand(stranger, 'admin_starter');
    expect(stranger.out.replies).toHaveLength(0);
    const after = await players.getSlime(database, before.id);
    expect([after.q, after.r]).toEqual([before.q, before.r]);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_terrain: свободный слайм — на ближайший холм (повтор — «уже»), в «Делах» камень и медь без олова; занятый — отказ; без аргумента — синтаксис; не админу — тишина', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2005';
    const admin = createCtx(2005);
    const id = (await players.getUser(database, 2005)).selected_slime_id;
    const spawn = await world.getSpawnCell(database);
    await database.query("UPDATE slimes SET q = $2, r = $3, activity = NULL, activity_event_id = NULL, afk = false, state = 'alive' WHERE id = $1", [id, spawn.q, spawn.r]);

    admin.match = 'hill';
    await bot.sendCommand(admin, 'admin_terrain');
    expect(admin.out.replies.pop().text).toMatch(/^🧭 Слайм на ближайшей клетке «Холм»/);
    const s = await players.getSlime(database, id);
    expect((await world.getCellInfo(database, s.q, s.r)).terrain).toBe('hill');
    await bot.sendCommand(admin, 'admin_terrain');
    expect(admin.out.replies.pop().text).toBe(`🧭 Слайм уже стоит на «Холм» — ${coords.text(s)}.`);
    const again = await players.getSlime(database, id);
    expect([again.q, again.r]).toEqual([s.q, s.r]);

    // «Дела» на холме: камень и медная руда, оловянной нет (GDD §15, 2026-12-12).
    await bot.sendCallback(admin, 'm:work');
    const work = admin.out.edits.at(-1);
    const labels = work.extra.reply_markup.inline_keyboard.flat().map((b) => b.text).join('\n');
    expect(labels).toContain('Медная руда');
    expect(labels).not.toContain('Оловянная');
    expect(work.text).not.toContain('Оловянная');

    admin.match = '';
    await bot.sendCommand(admin, 'admin_terrain');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_terrain');
    admin.match = 'river';
    await bot.sendCommand(admin, 'admin_terrain');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_terrain');

    await database.query(`UPDATE slimes SET q = $2, r = $3, activity = '{"type":"sleep","started_at":"2026-01-01T00:00:00Z","minutes":60}' WHERE id = $1`, [id, spawn.q, spawn.r]);
    admin.match = 'hill';
    await bot.sendCommand(admin, 'admin_terrain');
    expect(admin.out.replies.pop().text).toContain('Слайм занят');
    expect((await players.getSlime(database, id)).q).toBe(spawn.q);
    await database.query('UPDATE slimes SET activity = NULL WHERE id = $1', [id]);

    const stranger = createCtx(2001);
    const before = await players.getSlime(database, (await players.getUser(database, 2001)).selected_slime_id);
    stranger.match = 'hill';
    await bot.sendCommand(stranger, 'admin_terrain');
    expect(stranger.out.replies).toHaveLength(0);
    expect((await players.getSlime(database, before.id)).q).toBe(before.q);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_practice: практика навыка выбранного слайма ровно n (повтор — то же), освоение прежнее; плохой аргумент — синтаксис; не админу — тишина', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2005';
    const admin = createCtx(2005);
    const id = (await players.getUser(database, 2005)).selected_slime_id;
    await database.query("DELETE FROM slime_skills WHERE slime_id = $1 AND skill = 'carpentry'", [id]);
    await items.saveSkill(database, id, 'carpentry', { practice: 3, manual_successes: 2, mastered_at: null }, new Date());
    admin.match = 'carpentry 120';
    await bot.sendCommand(admin, 'admin_practice');
    expect(admin.out.replies.pop().text).toBe('🎓 Практика «Плотничество» у выбранного слайма: 120.');
    let sk = await items.getSkill(database, id, 'carpentry');
    expect(sk.practice).toBe(120);
    expect(sk.manual_successes).toBe(2);
    expect(sk.mastered_at).toBeNull();
    await bot.sendCommand(admin, 'admin_practice');
    expect((await items.getSkill(database, id, 'carpentry')).practice).toBe(120);
    admin.match = 'carpentry';
    await bot.sendCommand(admin, 'admin_practice');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_practice');

    const stranger = createCtx(2001);
    const sid = (await players.getUser(database, 2001)).selected_slime_id;
    await database.query("DELETE FROM slime_skills WHERE slime_id = $1 AND skill = 'carpentry'", [sid]);
    stranger.match = 'carpentry 500';
    await bot.sendCommand(stranger, 'admin_practice');
    expect(stranger.out.replies).toHaveLength(0);
    expect((await items.getSkill(database, sid, 'carpentry')).practice).toBe(0);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_master: навык выбранного слайма освоен (повтор — «уже»), практика прежняя; плохой аргумент — синтаксис; не админу — тишина', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2005';
    const admin = createCtx(2005);
    const id = (await players.getUser(database, 2005)).selected_slime_id;
    await database.query("DELETE FROM slime_skills WHERE slime_id = $1 AND skill = 'fishing'", [id]);
    await items.saveSkill(database, id, 'fishing', { practice: 3, manual_successes: 1, mastered_at: null }, new Date());
    admin.match = 'fishing';
    await bot.sendCommand(admin, 'admin_master');
    expect(admin.out.replies.pop().text).toBe('🎓 Навык «Рыболовство» у выбранного слайма освоен.');
    const sk = await items.getSkill(database, id, 'fishing');
    expect(sk.mastered_at).not.toBeNull();
    expect(sk.practice).toBe(3);
    await bot.sendCommand(admin, 'admin_master');
    expect(admin.out.replies.pop().text).toContain('уже освоен');
    expect((await items.getSkill(database, id, 'fishing')).mastered_at).toEqual(sk.mastered_at);
    admin.match = 'magic';
    await bot.sendCommand(admin, 'admin_master');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_master');

    const stranger = createCtx(2001);
    const sid = (await players.getUser(database, 2001)).selected_slime_id;
    await database.query("DELETE FROM slime_skills WHERE slime_id = $1 AND skill = 'fishing'", [sid]);
    stranger.match = 'fishing';
    await bot.sendCommand(stranger, 'admin_master');
    expect(stranger.out.replies).toHaveLength(0);
    expect((await items.getSkill(database, sid, 'fishing')).mastered_at).toBeNull();
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('«Дела» в АФК: строка занятия начинается с «🧠 В АФК ·»; выключил АФК — метки нет (GDD §8.2)', async () => {
    const admin = createCtx(2005);
    const id = (await players.getUser(database, 2005)).selected_slime_id;
    await database.query(`UPDATE slimes SET afk = true, autoplay_since = NULL, state = 'alive',
      activity = jsonb_build_object('type', 'gather', 'resource', 'herbs', 'started_at', now(), 'minutes', 3) WHERE id = $1`, [id]);
    await bot.sendCallback(admin, 'm:work');
    expect(admin.out.edits.at(-1).text).toMatch(/<blockquote><b>🧠 В АФК · 🧺 Собирает: .*Травы/);
    await bot.sendCallback(admin, 'm:slime');
    expect(admin.out.edits.at(-1).text).toContain('🧠 В АФК · ');
    await database.query('UPDATE slimes SET afk = false WHERE id = $1', [id]);
    await bot.sendCallback(admin, 'm:work');
    expect(admin.out.edits.at(-1).text).not.toContain('В АФК');
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [id]);
  });

  test('/admin_autoplay: свободный слайм — самоиграйка (повтор — «уже»), off — выкл.; АФК, аргумент — отказ; не админу — тишина', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2005';
    const admin = createCtx(2005);
    const id = (await players.getUser(database, 2005)).selected_slime_id;
    await database.query("UPDATE slimes SET activity = NULL, activity_event_id = NULL, afk = false, autoplay_since = NULL, state = 'alive' WHERE id = $1", [id]);

    admin.match = '';
    await bot.sendCommand(admin, 'admin_autoplay');
    expect(admin.out.replies.pop().text).toContain('Слайм в самоиграйке');
    expect((await players.getSlime(database, id)).autoplay_since).not.toBeNull();
    const { rows } = await database.query("SELECT 1 FROM scheduled_events WHERE type = 'slime.think' AND payload->>'slimeId' = $1 AND status = 'pending'", [String(id)]);
    expect(rows.length).toBeGreaterThan(0);
    await bot.sendCommand(admin, 'admin_autoplay');
    expect(admin.out.replies.pop().text).toContain('уже в самоиграйке');
    admin.match = 'off';
    await bot.sendCommand(admin, 'admin_autoplay');
    expect(admin.out.replies.pop().text).toContain('Самоиграйка выключена');
    expect((await players.getSlime(database, id)).autoplay_since).toBeNull();

    await database.query('UPDATE slimes SET afk = true WHERE id = $1', [id]);
    admin.match = '';
    await bot.sendCommand(admin, 'admin_autoplay');
    expect(admin.out.replies.pop().text).toContain('АФК');
    await database.query('UPDATE slimes SET afk = false WHERE id = $1', [id]);
    admin.match = 'x';
    await bot.sendCommand(admin, 'admin_autoplay');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_autoplay');

    const stranger = createCtx(2001);
    stranger.match = '';
    const sid = (await players.getUser(database, 2001)).selected_slime_id;
    await bot.sendCommand(stranger, 'admin_autoplay');
    expect(stranger.out.replies).toHaveLength(0);
    expect((await players.getSlime(database, sid)).autoplay_since).toBeNull();
    process.env.ADMIN_IDS = prevAdmins;
  });

  test('/admin_stump: свободный слайм — самоиграйка и бой с пнём (повтор — «уже»); ход в бою — самоиграйка выкл.; занятый, АФК, аргумент — отказ; не админу — тишина', async () => {
    const { manualTakeover } = require('../../src/handlers/manual-takeover');
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2005';
    const admin = createCtx(2005);
    const id = (await players.getUser(database, 2005)).selected_slime_id;
    await database.query("UPDATE slimes SET activity = NULL, activity_event_id = NULL, afk = false, autoplay_since = NULL, state = 'alive' WHERE id = $1", [id]);

    admin.match = '';
    await bot.sendCommand(admin, 'admin_stump');
    expect(admin.out.replies.pop().text).toContain('бьётся с пнём');
    let s = await players.getSlime(database, id);
    expect(s.activity).toMatchObject({ type: 'fight', monster: 'stump', afk: true });
    expect(s.autoplay_since).not.toBeNull();
    await bot.sendCommand(admin, 'admin_stump');
    expect(admin.out.replies.pop().text).toContain('уже бьётся с пнём');

    // Экран «Дела»: подсказка самоиграйки и «Вернуться к бою».
    await bot.sendCallback(admin, 'm:work');
    expect(admin.out.edits.at(-1).text).toContain('🌀 Это самоиграйка');
    // Ход в бою — ручное действие: самоиграйка выключена, бой — игрока.
    const press = { ...createCtx(2005), callbackQuery: { data: 'f:block' } };
    await manualTakeover({ database, afk: null })(press, async () => {});
    await combat.act(id, 'block');
    s = await players.getSlime(database, id);
    expect(s.autoplay_since).toBeNull();
    expect(s.activity).toMatchObject({ type: 'fight', afk: false });

    // Бой (не в самоиграйке) — занят.
    admin.match = '';
    await bot.sendCommand(admin, 'admin_stump');
    expect(admin.out.replies.pop().text).toContain('Слайм занят');
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL, afk = true WHERE id = $1', [id]);
    await bot.sendCommand(admin, 'admin_stump');
    expect(admin.out.replies.pop().text).toContain('АФК');
    await database.query('UPDATE slimes SET afk = false WHERE id = $1', [id]);
    admin.match = 'x';
    await bot.sendCommand(admin, 'admin_stump');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_stump');
    expect((await players.getSlime(database, id)).activity).toBeNull();

    const stranger = createCtx(2001);
    stranger.match = '';
    const sid = (await players.getUser(database, 2001)).selected_slime_id;
    const before = (await players.getSlime(database, sid)).activity;
    await bot.sendCommand(stranger, 'admin_stump');
    expect(stranger.out.replies).toHaveLength(0);
    expect((await players.getSlime(database, sid)).activity).toEqual(before);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_temperament и /admin_game_out: характер выбранного слайма, дичь его территории выбита (+ вожак) и возвращена; повтор — «уже»; синтаксис; не админу — тишина', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2005';
    const admin = createCtx(2005);
    const id = (await players.getUser(database, 2005)).selected_slime_id;
    const meadow = (await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c WHERE c.terrain = 'meadow' AND c.territory_id IS NOT NULL
      ORDER BY abs(c.q) + abs(c.r) LIMIT 1`)).rows[0];
    await database.query('UPDATE slimes SET q = $2, r = $3, temperament = $4 WHERE id = $1', [id, meadow.q, meadow.r, 'glutton']);

    admin.match = 'brawler';
    await bot.sendCommand(admin, 'admin_temperament');
    expect(admin.out.replies.pop().text).toContain('Характер выбранного слайма: ⚔️ Задира');
    expect((await players.getSlime(database, id)).temperament).toBe('brawler');
    await bot.sendCommand(admin, 'admin_temperament');
    expect(admin.out.replies.pop().text).toContain('уже характер');
    admin.match = 'x';
    await bot.sendCommand(admin, 'admin_temperament');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_temperament');

    const gameRow = async () => (await database.query("SELECT amount, max FROM territory_reserves WHERE territory_id = $1 AND resource = 'game'", [meadow.territory_id])).rows[0];
    const leaders = async () => (await database.query("SELECT boss_key FROM raid_bosses WHERE territory_id = $1 AND resource = 'game' AND defeated_at IS NULL", [meadow.territory_id])).rows;
    admin.match = '';
    await bot.sendCommand(admin, 'admin_game_out');
    expect(admin.out.replies.pop().text).toMatch(/дичь выбита, проснулся (Молодой вожак|Вожак стаи)/);
    expect(Number((await gameRow()).amount)).toBe(0);
    expect(await leaders()).toHaveLength(1);
    await bot.sendCommand(admin, 'admin_game_out');
    expect(admin.out.replies.pop().text).toContain('дичь уже выбита');
    expect(await leaders()).toHaveLength(1);
    admin.match = 'off';
    await bot.sendCommand(admin, 'admin_game_out');
    expect(admin.out.replies.pop().text).toContain('дичь снова полная');
    const g = await gameRow();
    expect(Number(g.amount)).toBe(Number(g.max));
    expect(await leaders()).toHaveLength(0);
    await bot.sendCommand(admin, 'admin_game_out');
    expect(admin.out.replies.pop().text).toContain('дичь и так полная');
    admin.match = 'on';
    await bot.sendCommand(admin, 'admin_game_out');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_game_out');
    // Территория без угодий (дичь — запас всей территории, GDD §3.6.1).
    const noGame = (await database.query(`SELECT c.q, c.r FROM cells c WHERE c.territory_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM cells x WHERE x.territory_id = c.territory_id AND x.terrain = ANY($1)) ORDER BY abs(c.q) + abs(c.r) LIMIT 1`,
    [require('../../src/constants/world').GAME.terrains])).rows[0];
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [id, noGame.q, noGame.r]);
    admin.match = '';
    await bot.sendCommand(admin, 'admin_game_out');
    expect(admin.out.replies.pop().text).toContain('дичи не бывает');

    const stranger = createCtx(2001);
    stranger.match = 'brawler';
    await bot.sendCommand(stranger, 'admin_temperament');
    stranger.match = '';
    await bot.sendCommand(stranger, 'admin_game_out');
    expect(stranger.out.replies).toHaveLength(0);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_item: админу — ровно n предмета в сумке выбранного слайма, повтор — то же; плохой аргумент — синтаксис; не админу — тишина', async () => {
    const itemsRepo = require('../../src/repositories/items');
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2005';
    const admin = createCtx(2005);
    const id = (await players.getUser(database, 2005)).selected_slime_id;
    for (let i = 0; i < 2; i++) {
      admin.match = 'wild_grain 6';
      await bot.sendCommand(admin, 'admin_item');
      expect(admin.out.replies.pop().text).toContain('×6');
      expect((await itemsRepo.countByType(database, id)).wild_grain).toBe(6);
    }
    admin.match = 'club';
    await bot.sendCommand(admin, 'admin_item');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_item');

    const stranger = createCtx(2001);
    stranger.match = 'wild_grain 6';
    const sid = (await players.getUser(database, 2001)).selected_slime_id;
    const before = (await itemsRepo.countByType(database, sid)).wild_grain || 0;
    await bot.sendCommand(stranger, 'admin_item');
    expect(stranger.out.replies).toHaveLength(0);
    expect((await itemsRepo.countByType(database, sid)).wild_grain || 0).toBe(before);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_stacks: еда «от разных поваров» в сумке — одна стопка ×4 🟢, повтор — то же; плохой аргумент — синтаксис; не админу — тишина', async () => {
    const itemsRepo = require('../../src/repositories/items');
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2005';
    const admin = createCtx(2005);
    const id = (await players.getUser(database, 2005)).selected_slime_id;
    for (let i = 0; i < 2; i++) {
      admin.match = '';
      await bot.sendCommand(admin, 'admin_stacks');
      const text = admin.out.replies.pop().text;
      expect(text).toContain('Жареное мясо');
      expect(text).toContain('стопок: 1');
      expect(text).toContain('×4');
      const meat = (await itemsRepo.listInventory(database, id)).filter((it) => it.type_key === 'fried_meat');
      expect(meat).toHaveLength(1);
      expect(meat[0]).toMatchObject({ quantity: 4, quality: 2, rarity: 1, maker_slime_id: null });
    }
    admin.match = 'wood';
    await bot.sendCommand(admin, 'admin_stacks');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_stacks');

    const stranger = createCtx(2001);
    stranger.match = '';
    const sid = (await players.getUser(database, 2001)).selected_slime_id;
    const before = (await itemsRepo.countByType(database, sid)).fried_meat || 0;
    await bot.sendCommand(stranger, 'admin_stacks');
    expect(stranger.out.replies).toHaveLength(0);
    expect((await itemsRepo.countByType(database, sid)).fried_meat || 0).toBe(before);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_hp: здоровье выбранного слайма ровно n (по умолчанию 1, не выше максимума), повтор — то же; мёртвому — отказ; плохой аргумент — синтаксис; не админу — тишина', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2005';
    const admin = createCtx(2005);
    const id = (await players.getUser(database, 2005)).selected_slime_id;
    const before = await players.getSlime(database, id);
    for (let i = 0; i < 2; i++) {
      admin.match = '';
      await bot.sendCommand(admin, 'admin_hp');
      expect(admin.out.replies.pop().text).toMatch(/^❤️ Здоровье выбранного слайма: 1\/\d+\.$/);
      expect(Number((await players.getSlime(database, id)).hp)).toBe(1);
    }
    admin.match = '999';
    await bot.sendCommand(admin, 'admin_hp');
    const [, n, max] = admin.out.replies.pop().text.match(/: (\d+)\/(\d+)\./);
    expect(n).toBe(max);
    expect(Number((await players.getSlime(database, id)).hp)).toBe(Number(max));
    admin.match = '0';
    await bot.sendCommand(admin, 'admin_hp');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_hp');
    await players.updateSlimeNeeds(database, id, { state: 'dead' });
    admin.match = '5';
    await bot.sendCommand(admin, 'admin_hp');
    expect(admin.out.replies.pop().text).toBe('Слайм погиб — дождись воскрешения.');
    expect(Number((await players.getSlime(database, id)).hp)).toBe(Number(max));
    await players.updateSlimeNeeds(database, id, { state: before.state, hp: before.hp, hp_at: before.hp_at });

    const stranger = createCtx(2001);
    const sid = (await players.getUser(database, 2001)).selected_slime_id;
    const strangerHp = Number((await players.getSlime(database, sid)).hp);
    stranger.match = '';
    await bot.sendCommand(stranger, 'admin_hp');
    expect(stranger.out.replies).toHaveLength(0);
    expect(Number((await players.getSlime(database, sid)).hp)).toBe(strangerHp);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_stamina: выносливость выбранного слайма ровно n (по умолчанию 0, не выше максимума), повтор — то же; мёртвому — отказ; плохой аргумент — синтаксис; не админу — тишина', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2005';
    const admin = createCtx(2005);
    const id = (await players.getUser(database, 2005)).selected_slime_id;
    const before = await players.getSlime(database, id);
    for (let i = 0; i < 2; i++) {
      admin.match = '';
      await bot.sendCommand(admin, 'admin_stamina');
      expect(admin.out.replies.pop().text).toMatch(/^⚡ Выносливость выбранного слайма: 0\/\d+\.$/);
      expect(Number((await players.getSlime(database, id)).stamina)).toBe(0);
    }
    admin.match = '999';
    await bot.sendCommand(admin, 'admin_stamina');
    const [, n, max] = admin.out.replies.pop().text.match(/: (\d+)\/(\d+)\./);
    expect(n).toBe(max);
    expect(Number((await players.getSlime(database, id)).stamina)).toBe(Number(max));
    admin.match = 'x';
    await bot.sendCommand(admin, 'admin_stamina');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_stamina');
    await players.updateSlimeNeeds(database, id, { state: 'dead' });
    admin.match = '5';
    await bot.sendCommand(admin, 'admin_stamina');
    expect(admin.out.replies.pop().text).toBe('Слайм погиб — дождись воскрешения.');
    expect(Number((await players.getSlime(database, id)).stamina)).toBe(Number(max));
    await players.updateSlimeNeeds(database, id, { state: before.state, stamina: before.stamina, stamina_at: before.stamina_at });

    const stranger = createCtx(2001);
    const sid = (await players.getUser(database, 2001)).selected_slime_id;
    const strangerSt = Number((await players.getSlime(database, sid)).stamina);
    stranger.match = '';
    await bot.sendCommand(stranger, 'admin_stamina');
    expect(stranger.out.replies).toHaveLength(0);
    expect(Number((await players.getSlime(database, sid)).stamina)).toBe(strangerSt);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_shelter [off] и /admin_die: убежище в шалаше рода, повтор — «уже»; гибель — воскрешение через минуту; не админу — тишина', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2078';
    const { ensurePlayer } = require('../../src/services/playerService');
    const me = await ensurePlayer(database, { userId: 2078, firstName: 'H', language: 'ru' });
    const admin = createCtx(2078);
    const shelterRow = async () => (await database.query(
      'SELECT b.kind, b.q, b.r FROM shelters s JOIN buildings b ON b.id = s.building_id WHERE s.slime_id = $1', [me.slime.id]
    )).rows[0];

    admin.match = '';
    await bot.sendCommand(admin, 'admin_shelter');
    expect(admin.out.replies.pop().text).toMatch(/^🛖 Выбранный слайм заселён в шалаш рода — это его убежище: клетка \(-?\d+, -?\d+\) в «.+»\.$/);
    const sh = await shelterRow();
    expect(sh.kind).toBe('hut');
    const at = await players.getSlime(database, me.slime.id);
    expect({ q: at.q, r: at.r }).toEqual({ q: sh.q, r: sh.r });
    await bot.sendCommand(admin, 'admin_shelter');
    expect(admin.out.replies.pop().text).toMatch(/^🛖 Убежище выбранного слайма уже в шалаше рода/);
    expect((await database.query('SELECT count(*)::int AS n FROM shelters WHERE slime_id = $1', [me.slime.id])).rows[0].n).toBe(1);
    admin.match = 'x';
    await bot.sendCommand(admin, 'admin_shelter');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_shelter');

    // /admin_die: гибель, воскрешение через минуту; мёртвому — отказ.
    admin.match = '';
    await bot.sendCommand(admin, 'admin_die');
    expect(admin.out.replies.pop().text).toBe('💀 Выбранный слайм погиб. Воскреснет через минуту — придёт сообщение, где именно.');
    const dead = await players.getSlime(database, me.slime.id);
    expect(dead.state).toBe('dead');
    const left = new Date(dead.revive_at).getTime() - Date.now();
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThanOrEqual(60 * 1000);
    const { rows: [ev] } = await database.query('SELECT type, status FROM scheduled_events WHERE id = $1', [dead.activity_event_id]);
    expect(ev).toEqual({ type: 'slime.revive', status: 'pending' });
    await bot.sendCommand(admin, 'admin_die');
    expect(admin.out.replies.pop().text).toBe('Слайм погиб — дождись воскрешения.');
    admin.match = '1';
    await bot.sendCommand(admin, 'admin_die');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_die');

    admin.match = 'off';
    await bot.sendCommand(admin, 'admin_shelter');
    expect(admin.out.replies.pop().text).toBe('🚫 Убежище выбранного слайма снято.');
    expect(await shelterRow()).toBeUndefined();
    await bot.sendCommand(admin, 'admin_shelter');
    expect(admin.out.replies.pop().text).toBe('🚫 У выбранного слайма и так нет убежища.');

    const stranger = createCtx(2001);
    const sid = (await players.getUser(database, 2001)).selected_slime_id;
    stranger.match = '';
    await bot.sendCommand(stranger, 'admin_shelter');
    await bot.sendCommand(stranger, 'admin_die');
    expect(stranger.out.replies).toHaveLength(0);
    expect((await players.getSlime(database, sid)).state).not.toBe('dead');
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_slimes: в роду не меньше n слаймов (по умолчанию 2), выбранный тот же, повтор — «уже»; плохой аргумент — синтаксис; не админу — тишина', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2077';
    const { ensurePlayer } = require('../../src/services/playerService');
    const me = await ensurePlayer(database, { userId: 2077, firstName: 'S', language: 'ru' });
    const admin = createCtx(2077);
    const count = async () => (await players.listSlimesOfHouse(database, me.slime.house_id)).length;
    expect(await count()).toBe(1);
    admin.match = '';
    await bot.sendCommand(admin, 'admin_slimes');
    expect(admin.out.replies.pop().text).toMatch(/^🐣 В роду теперь 2 слаймов, родились: .+\.$/);
    expect(await count()).toBe(2);
    expect((await players.getUser(database, 2077)).selected_slime_id).toBe(me.slime.id);
    await bot.sendCommand(admin, 'admin_slimes');
    expect(admin.out.replies.pop().text).toBe('🐣 В роду уже не меньше 2 слаймов.');
    expect(await count()).toBe(2);
    admin.match = '3';
    await bot.sendCommand(admin, 'admin_slimes');
    expect(await count()).toBe(3);
    admin.match = '1';
    await bot.sendCommand(admin, 'admin_slimes');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_slimes');
    expect(await count()).toBe(3);

    const stranger = createCtx(2001);
    const strangerHouse = (await players.getSlime(database, (await players.getUser(database, 2001)).selected_slime_id)).house_id;
    const before = (await players.listSlimesOfHouse(database, strangerHouse)).length;
    stranger.match = '5';
    await bot.sendCommand(stranger, 'admin_slimes');
    expect(stranger.out.replies).toHaveLength(0);
    expect((await players.listSlimesOfHouse(database, strangerHouse)).length).toBe(before);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_fatigue: усталость выбранного слайма ровно n (по умолчанию 100), повтор — то же; плохой аргумент — синтаксис; не админу — тишина', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2005';
    const admin = createCtx(2005);
    const id = (await players.getUser(database, 2005)).selected_slime_id;
    for (let i = 0; i < 2; i++) {
      admin.match = '';
      await bot.sendCommand(admin, 'admin_fatigue');
      expect(admin.out.replies.pop().text).toBe('😴 Усталость выбранного слайма: 100/100.');
      expect(Number((await players.getSlime(database, id)).fatigue)).toBe(100);
    }
    admin.match = '0';
    await bot.sendCommand(admin, 'admin_fatigue');
    expect(Number((await players.getSlime(database, id)).fatigue)).toBe(0);
    admin.match = '200';
    await bot.sendCommand(admin, 'admin_fatigue');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_fatigue');

    const stranger = createCtx(2001);
    const sid = (await players.getUser(database, 2001)).selected_slime_id;
    const before = Number((await players.getSlime(database, sid)).fatigue);
    stranger.match = '';
    await bot.sendCommand(stranger, 'admin_fatigue');
    expect(stranger.out.replies).toHaveLength(0);
    expect(Number((await players.getSlime(database, sid)).fatigue)).toBe(before);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_news: Весточка выбранного слайма с шуткой из набора; неверный аргумент — синтаксис; не админу — тишина; outbox не трогает', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2005';
    const ru = require('../../src/locales/ru.json');
    const admin = createCtx(2005);
    const slime = await players.getSlime(database, (await players.getUser(database, 2005)).selected_slime_id);
    const outboxBefore = (await database.query('SELECT count(*)::int AS n FROM outbox')).rows[0].n;
    admin.match = '';
    await bot.sendCommand(admin, 'admin_news');
    const [head, joke] = admin.out.replies.pop().text.split('\n');
    expect(head).toBe(`🗞 Вести от ${slime.name}: плюнул в ${ru.monster.biter_hare} и сбежал — 1 раз(а).`);
    expect(ru.autoplay_news_joke.fled.map((j) => `<i>${j.replace('{{monster}}', ru.monster.biter_hare).replace('{{name}}', slime.name)}</i>`)).toContain(joke);
    admin.match = 'boom';
    await bot.sendCommand(admin, 'admin_news');
    expect(admin.out.replies.pop().text).toContain('«Бабах!»');
    admin.match = 'xyz';
    await bot.sendCommand(admin, 'admin_news');
    expect(admin.out.replies.pop().text).toContain('Синтаксис: /admin_news');
    expect((await database.query('SELECT count(*)::int AS n FROM outbox')).rows[0].n).toBe(outboxBefore);

    const stranger = createCtx(2001);
    stranger.match = '';
    await bot.sendCommand(stranger, 'admin_news');
    expect(stranger.out.replies).toHaveLength(0);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_reroll_name: админу — новое имя на языке клиента или указанном; не админу — тишина; плохой аргумент — синтаксис', async () => {
    const slimeOf = async (id) => players.getSlime(database, (await players.getUser(database, id)).selected_slime_id);
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = '2005';
    const admin = createCtx(2005);
    admin.from.language_code = 'en-US';

    admin.match = '';
    await bot.sendCommand(admin, 'admin_reroll_name');
    const en = await slimeOf(2005);
    expect(en.name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+ [1-9]\d{3}$/);
    expect(admin.out.replies.pop().text).toContain(`<b>${en.name}</b>`);

    admin.match = 'ru';
    await bot.sendCommand(admin, 'admin_reroll_name');
    expect((await slimeOf(2005)).name).toMatch(/^[А-ЯЁ][а-яё]+ [А-ЯЁ][а-яё]+ [1-9]\d{3}$/);

    admin.match = 'de';
    await bot.sendCommand(admin, 'admin_reroll_name');
    expect(admin.out.replies.pop().text).toContain('/admin_reroll_name [ru|en]');

    const stranger = createCtx(2001);
    const before = (await slimeOf(2001)).name;
    stranger.match = '';
    await bot.sendCommand(stranger, 'admin_reroll_name');
    expect(stranger.out.replies).toHaveLength(0);
    expect((await slimeOf(2001)).name).toBe(before);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });
});
