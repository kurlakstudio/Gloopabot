// Интеграция слоя 4: сводки, фильтр уведомлений, лента мира, экран настроек (техдизайн слоя 4).
// Нужна DATABASE_URL_TEST (все таблицы в ней очищаются!). Без неё — пропуск.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createDigestService, DIGEST_EVENT } = require('../../src/services/digestService');
const { createSender } = require('../../src/worker/sender');
const { registerNotifyHandlers } = require('../../src/handlers/notify-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const worldFeed = require('../../src/services/worldFeedService');
const events = require('../../src/repositories/events');
const players = require('../../src/repositories/players');
const world = require('../../src/repositories/world');
const { assertTelegramHtml } = require('../utils/telegram-html');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const USER = 4001;

describeDb('слой 4: сводки и уведомления (PostgreSQL)', () => {
  let clock;
  let digest;
  let house;
  let slime;

  function fakeApi() {
    const sent = [];
    return {
      sent,
      sendMessage: async (chatId, text, extra) => { assertTelegramHtml(text, extra); sent.push({ chatId, text, extra }); }
    };
  }

  async function pendingDigests() {
    const { rows } = await database.query(
      "SELECT due_at FROM scheduled_events WHERE type = $1 AND status = 'pending' AND (payload->>'userId')::bigint = $2",
      [DIGEST_EVENT, USER]
    );
    return rows;
  }

  async function outbox(kind) {
    return (await database.query("SELECT * FROM outbox WHERE kind = $1 AND status = 'pending' ORDER BY id", [kind])).rows;
  }

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, world_firsts, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    ({ house, slime } = await ensurePlayer(database, { userId: USER, firstName: 'Тест', language: 'ru' }));
  });

  afterAll(async () => {
    await database.close();
  });

  beforeEach(async () => {
    clock = createFakeClock('2026-12-08T05:00:00Z'); // 08:00 МСК
    digest = createDigestService({ database, clock, random: () => 0 });
    await database.query('DELETE FROM outbox');
  });

  test('новому игроку сразу ставится сводка по расписанию; bootstrap не дублирует', async () => {
    expect(await pendingDigests()).toHaveLength(1);
    expect(await digest.bootstrap()).toBe(0);
    await database.transaction((db) => digest.reschedule(db, USER));
    const rows = await pendingDigests();
    expect(rows).toHaveLength(1);
    expect(rows[0].due_at.toISOString()).toBe('2026-12-08T06:00:00.000Z'); // 09:00 МСК
  });

  test('сводка собирается из журнала; пустой период — не отправляется', async () => {
    await database.query('UPDATE users SET last_digest_at = $2 WHERE user_id = $1', [USER, new Date('2026-12-07T18:00:00Z')]);
    await events.addJournalEntry(database, { houseId: house.id, slimeId: slime.id, type: 'gather.success', params: { resource: 'berries', quantity: 2 } });
    await events.addJournalEntry(database, { houseId: house.id, slimeId: slime.id, type: 'fight.win', params: { monster: 'slug_beetle' } });
    await database.query("UPDATE journal_entries SET created_at = '2026-12-08T03:00:00Z'");

    clock.set(new Date('2026-12-08T06:00:00Z'));
    await database.transaction((db) => digest.handleDigestEvent(db, { payload: { userId: USER } }));
    const [msg] = await outbox('digest');
    expect(msg.payload.text).toContain('Утренняя сводка рода');
    expect(msg.payload.text).toContain('Ягоды ×2');
    expect(msg.payload.text).toContain('побед: 1');
    // Следующая — вечером, 21:00 МСК.
    expect((await pendingDigests()).map((r) => r.due_at.toISOString())).toEqual(['2026-12-08T18:00:00.000Z']);

    clock.set(new Date('2026-12-08T18:00:00Z'));
    await database.transaction((db) => digest.handleDigestEvent(db, { payload: { userId: USER } }));
    expect(await outbox('digest')).toHaveLength(1);
  });

  test('отправитель: сводка с кнопками; выключенная категория и тихие часы — пропуск', async () => {
    const api = fakeApi();
    const sender = createSender({ database, api, clock, logger: { error: () => {} } });
    await events.enqueueMessage(database, {
      chatId: USER, kind: 'digest',
      payload: { text: '☀️ <b>Сводка</b>', buttons: [{ key: 'digest.btn_open', data: 's:open' }, { key: 'digest.btn_settings', data: 'n:new' }] }
    });
    await events.enqueueMessage(database, { chatId: USER, payload: { key: 'gather.success', params: { name: 'X', resource: 'berries', quantity: 1 } } });
    await players.setNotificationSettings(database, USER, { categories: { results: false } });
    await sender.runOnce();
    expect(api.sent).toHaveLength(1);
    expect(buttons(api.sent[0].extra)).toEqual(['s:open~', 'n:new~']);
    const { rows } = await database.query('SELECT status FROM outbox ORDER BY id');
    expect(rows.map((r) => r.status)).toEqual(['sent', 'skipped']);

    // Тихие часы 23–08 МСК: в 02:00 МСК гибель не будит, в 09:00 — приходит.
    await players.setNotificationSettings(database, USER, { dnd: { enabled: true, start: 23, end: 8 } });
    clock.set(new Date('2026-12-07T23:00:00Z'));
    await events.enqueueMessage(database, { chatId: USER, payload: { key: 'fight.revived', params: { name: 'X' } } });
    await sender.runOnce();
    expect(api.sent).toHaveLength(1);
    clock.set(new Date('2026-12-08T06:00:00Z'));
    await events.enqueueMessage(database, { chatId: USER, payload: { key: 'fight.revived', params: { name: 'X' } } });
    await sender.runOnce();
    expect(api.sent).toHaveLength(2);
    await players.setNotificationSettings(database, USER, {});
  });

  test('длинная сводка (> 4096) — несколькими сообщениями, кнопки под последним (баг альфы)', async () => {
    await database.query("UPDATE outbox SET status = 'sent' WHERE status = 'pending'");
    const api = fakeApi();
    const block = (i) => `🟢 <b>Слайм ${i}</b>\n` + Array.from({ length: 12 }, (_, k) => `🧺 строка ${k} `.padEnd(40, '·')).join('\n');
    const text = ['☀️ <b>Сводка</b>', ...Array.from({ length: 10 }, (_, i) => block(i))].join('\n\n');
    expect(text.length).toBeGreaterThan(4096);
    await events.enqueueMessage(database, {
      chatId: USER, kind: 'digest',
      payload: { text, buttons: [{ key: 'digest.btn_open', data: 's:open' }] }
    });
    await createSender({ database, api, clock, logger: { error: () => {} } }).runOnce();
    expect(api.sent.length).toBeGreaterThan(1);
    for (const m of api.sent) expect(m.text.length).toBeLessThanOrEqual(4096);
    expect(api.sent.slice(0, -1).every((m) => !m.extra.reply_markup)).toBe(true);
    expect(buttons(api.sent[api.sent.length - 1].extra)).toEqual(['s:open~']);
    const { rows } = await database.query("SELECT status FROM outbox WHERE kind = 'digest' ORDER BY id DESC LIMIT 1");
    expect(rows[0].status).toBe('sent');
  });

  test('/admin_journal_fill и /admin_digest: длинная сводка рода из 10 слаймов — по кнопке и через воркер частями, кнопки под последней; не админу — тишина', async () => {
    const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
    const { createSlime } = require('../../src/repositories/players');
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = String(USER);
    clock.set(new Date(Date.now() + 60 * 1000)); // журнал пишется временем базы
    digest = createDigestService({ database, clock, random: () => 0 });
    const bot = createFakeBot();
    registerAdminHandlers(bot, { database, digest });
    registerNotifyHandlers(bot, { database, digest });
    const have = (await players.listSlimesOfHouse(database, house.id)).length;
    for (let i = have; i < 10; i++) await createSlime(database, { houseId: house.id, name: `Капля ${i}`, q: slime.q, r: slime.r });
    await database.query("UPDATE outbox SET status = 'sent' WHERE status = 'pending'");
    const real = (await database.query('SELECT count(*)::int AS n FROM journal_entries WHERE house_id = $1', [house.id])).rows[0].n;
    const ctx = createCtx(USER);

    ctx.match = '6000';
    await bot.sendCommand(ctx, 'admin_journal_fill');
    expect(ctx.out.replies.pop().text).toMatch(/добавлено тестовых записей: \d+ \(слаймов: 10\)/);
    const fill = async () => (await database.query("SELECT count(*)::int AS n FROM journal_entries WHERE house_id = $1 AND params->>'admin_fill' = 'true'", [house.id])).rows[0].n;
    const n1 = await fill();
    await bot.sendCommand(ctx, 'admin_journal_fill'); // повтор — заменяет, не добавляет
    ctx.out.replies.pop();
    expect(await fill()).toBe(n1);
    expect((await database.query('SELECT count(*)::int AS n FROM journal_entries WHERE house_id = $1', [house.id])).rows[0].n).toBe(real + n1);

    // По кнопке «📜 Сводка» — частями, каждая ≤ 4096.
    await database.query('UPDATE users SET last_digest_at = $2 WHERE user_id = $1', [USER, new Date(Date.now() - 3600e3)]);
    const before = ctx.out.replies.length;
    await bot.sendCallback(ctx, 'n:digest');
    const parts = ctx.out.replies.slice(before);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) { expect(p.text.length).toBeLessThanOrEqual(4096); assertTelegramHtml(p.text, p.extra); }
    expect(parts.slice(1).every((p) => p.text.startsWith('🟢'))).toBe(true); // разрез между блоками слаймов

    // /admin_digest 24 — через очередь воркера, хотя период «с прошлой» уже пуст.
    ctx.match = '24';
    await bot.sendCommand(ctx, 'admin_digest');
    expect(ctx.out.replies.pop().text).toMatch(/Сводка за 24 ч поставлена в очередь: \d+ знаков, придёт сообщениями: [2-9]/);
    const api = fakeApi();
    await createSender({ database, api, clock, logger: { error: () => {} } }).runOnce();
    expect(api.sent.length).toBeGreaterThan(1);
    expect(api.sent.slice(0, -1).every((m) => !m.extra.reply_markup)).toBe(true);
    expect(buttons(api.sent.at(-1).extra)).toContain('n:new~');

    ctx.match = 'x';
    await bot.sendCommand(ctx, 'admin_digest');
    expect(ctx.out.replies.pop().text).toContain('Синтаксис: /admin_digest');
    await bot.sendCommand(ctx, 'admin_journal_fill');
    expect(ctx.out.replies.pop().text).toContain('Синтаксис: /admin_journal_fill');

    const stranger = createCtx(USER + 1);
    stranger.match = '';
    await bot.sendCommand(stranger, 'admin_digest');
    await bot.sendCommand(stranger, 'admin_journal_fill');
    expect(stranger.out.replies).toHaveLength(0);
    await database.query("DELETE FROM journal_entries WHERE params->>'admin_fill' = 'true'");
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('last_active_at: новый игрок — сразу, касание — не чаще раза в минуту, сводка не трогает (баг альфы)', async () => {
    const get = async () => (await players.getUser(database, USER)).last_active_at;
    expect(await get()).not.toBeNull();
    await database.query("UPDATE users SET last_active_at = now() - interval '10 minutes' WHERE user_id = $1", [USER]);
    const old = await get();
    await players.touchActive(database, USER);
    const fresh = await get();
    expect(fresh.getTime()).toBeGreaterThan(old.getTime());
    await players.touchActive(database, USER);
    expect((await get()).getTime()).toBe(fresh.getTime());
    clock.set(new Date('2026-12-08T18:00:00Z'));
    await database.transaction((db) => digest.handleDigestEvent(db, { payload: { userId: USER } }));
    expect((await get()).getTime()).toBe(fresh.getTime());
  });

  test('лента мира: «первым освоил» — один раз, в обе языковые темы', async () => {
    process.env.WORLD_FEED_CHAT_ID = '-100123';
    process.env.WORLD_FEED_THREAD_RU = '11';
    process.env.WORLD_FEED_THREAD_EN = '22';
    const prevEnv = process.env.BOT_ENV;
    delete process.env.BOT_ENV;
    try {
      expect(await database.transaction((db) => worldFeed.onSkillMastered(db, slime, 'foraging'))).toBe(true);
      expect(await database.transaction((db) => worldFeed.onSkillMastered(db, slime, 'foraging'))).toBe(false);
      expect(await outbox('feed')).toHaveLength(2);

      const api = fakeApi();
      await createSender({ database, api, clock }).runOnce();
      const byThread = Object.fromEntries(api.sent.map((m) => [m.extra.message_thread_id, m]));
      expect(String(byThread[11].chatId)).toBe('-100123');
      expect(byThread[11].text).toContain('первым в мире освоил навык «Собирательство»');
      expect(byThread[22].text).toContain('first in the world to master');
    } finally {
      delete process.env.WORLD_FEED_CHAT_ID;
      delete process.env.WORLD_FEED_THREAD_RU;
      delete process.env.WORLD_FEED_THREAD_EN;
      if (prevEnv !== undefined) process.env.BOT_ENV = prevEnv;
    }
  });

  test('экран настроек: частота, категории, тихие часы, часовой пояс, сводка по запросу', async () => {
    const bot = createFakeBot();
    registerNotifyHandlers(bot, { database, digest });
    const ctx = createCtx(USER);

    await bot.sendCallback(ctx, 'n:open');
    expect(ctx.out.edits[0].text).toContain('Уведомления');
    expect(ctx.out.edits[0].text).toContain('UTC+3');
    expect(buttons(ctx.out.edits[0].extra)).toEqual(expect.arrayContaining(['n:f', 'n:c:death', 'n:d', 'n:tz:+', 'm:slime']));

    await bot.sendCallback(ctx, 'n:f:0');
    expect(await pendingDigests()).toHaveLength(0); // только по запросу
    await bot.sendCallback(ctx, 'n:f:4');
    expect(await pendingDigests()).toHaveLength(1);

    await bot.sendCallback(ctx, 'n:c:afk');
    await bot.sendCallback(ctx, 'n:d');
    await bot.sendCallback(ctx, 'n:ds:+');
    await bot.sendCallback(ctx, 'n:tz:-');
    const user = await players.getUser(database, USER);
    expect(user.notification_settings).toMatchObject({ digestPerDay: 4, categories: { afk: false }, dnd: { enabled: true, start: 0 } });
    expect(user.timezone_offset).toBe(120);
    expect(ctx.out.edits[ctx.out.edits.length - 1].text).toContain('UTC+2');

    await bot.sendCallback(ctx, 'n:new');
    expect(ctx.out.replies[0].text).toContain('Уведомления');

    // Сводка по запросу: приходит ответом, в очередь не ставится. Журнал пишется с now() базы.
    clock.set(new Date(Date.now() + 60 * 1000));
    await database.query('UPDATE users SET last_digest_at = $2 WHERE user_id = $1', [USER, new Date(Date.now() - 60 * 1000)]);
    await events.addJournalEntry(database, { houseId: house.id, slimeId: slime.id, type: 'sleep.done', params: {} });
    await bot.sendCallback(ctx, 'n:digest');
    expect(ctx.out.replies[1].text).toContain('снов: 1');
    await bot.sendCallback(ctx, 'n:digest');
    expect(ctx.out.replies[2].text).toContain('Пока ничего нового');
    expect(await outbox('digest')).toHaveLength(0);
  });
});
