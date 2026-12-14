// Поэтапное открытие (GDD §9.4): скрытая кнопка из старого сообщения и кнопка меню скрытого
// раздела — «пока рано», до обработчика не доходит. Проверяется на настоящем grammY.

const { Bot } = require('grammy');
const { tutorialMiddleware, sectionOfText } = require('../../src/middlewares/tutorial');
const { translate } = require('../../src/locales');
const players = require('../../src/repositories/players');

const BOT_INFO = { id: 1, is_bot: true, first_name: 'Gloopabot', username: 'Gloopabot', can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false };

function makeBot(tutorial) {
  jest.spyOn(players, 'getUser').mockResolvedValue({ user_id: 42, tutorial });
  const bot = new Bot('test-token', { botInfo: BOT_INFO });
  const seen = { callbacks: [], texts: [], answers: [], replies: [] };
  bot.api.config.use(async (prev, method, payload) => {
    if (method === 'answerCallbackQuery') seen.answers.push(payload);
    if (method === 'sendMessage') seen.replies.push(payload.text);
    return { ok: true, result: true };
  });
  bot.use((ctx, next) => { ctx.t = (k, p) => translate('ru', k, p); return next(); });
  bot.use(tutorialMiddleware({ database: { isEnabled: () => true } }));
  bot.on('callback_query:data', (ctx) => { seen.callbacks.push(ctx.callbackQuery.data); });
  bot.on('message:text', (ctx) => { seen.texts.push(ctx.message.text); });
  return { bot, seen };
}

let id = 0;
const from = { id: 42, is_bot: false, first_name: 'A' };
const chat = { id: 42, type: 'private', first_name: 'A' };
const cb = (data) => ({ update_id: ++id, callback_query: { id: String(id), from, chat_instance: '1', data, message: { message_id: id, date: 0, chat, text: 'x' } } });
const msg = (text) => ({ update_id: ++id, message: { message_id: id, date: 0, chat, from, text } });

describe('tutorialMiddleware', () => {
  test('новичок: скрытая кнопка — «пока рано» с шагом, открытая — проходит; меню 🗺 закрыто, 🔨 открыто', async () => {
    const { bot, seen } = makeBot({});
    await bot.handleUpdate(cb('a:skills'));
    await bot.handleUpdate(cb('k:on'));
    await bot.handleUpdate(cb('a:g:berries'));
    await bot.handleUpdate(cb('s:stop:work'));
    expect(seen.callbacks).toEqual(['a:g:berries', 's:stop:work']);
    expect(seen.answers).toHaveLength(2);
    expect(seen.answers[0].show_alert).toBe(true);
    expect(seen.answers[0].text).toContain('Пока рано');
    expect(seen.answers[0].text).toContain('Шаг 1 из 8');
    await bot.handleUpdate(msg('🗺'));
    await bot.handleUpdate(msg('🔸🧠'));
    await bot.handleUpdate(msg('🔨'));
    await bot.handleUpdate(msg('привет'));
    expect(seen.texts).toEqual(['🔨', 'привет']);
    expect(seen.replies).toHaveLength(2);
    expect(seen.replies[0]).toContain('Пока рано');
  });

  test('после сбора карта открыта; путь пройден — всё проходит без проверок', async () => {
    let b = makeBot({ steps: { name: 'x', gather: 'x' } });
    await b.bot.handleUpdate(msg('🗺'));
    await b.bot.handleUpdate(cb('a:skills'));
    await b.bot.handleUpdate(cb('a:cook'));
    await b.bot.handleUpdate(cb('a:dr:1'));
    expect(b.seen.texts).toEqual(['🗺']);
    // Ремесло (готовка) — уже на шаге «Съешь», выбросить — ещё нет.
    expect(b.seen.callbacks).toEqual(['a:skills', 'a:cook']);
    b = makeBot({ skipped: '2026-12-12T07:00:00Z', legacy: true });
    await b.bot.handleUpdate(cb('rl:o'));
    await b.bot.handleUpdate(msg('🧠 АФК'));
    expect(b.seen.callbacks).toEqual(['rl:o']);
    expect(b.seen.texts).toEqual(['🧠 АФК']);
    expect(b.seen.answers).toHaveLength(0);
  });

  test('без игрока в базе (до /start) — всё открыто; ctx.menuSections у новичка — три кнопки', async () => {
    jest.spyOn(players, 'getUser').mockResolvedValue(null);
    const bot = new Bot('test-token', { botInfo: BOT_INFO });
    let sections = null;
    bot.use(tutorialMiddleware({ database: { isEnabled: () => true } }));
    bot.on('callback_query:data', (ctx) => { sections = ctx.menuSections; });
    bot.api.config.use(async () => ({ ok: true, result: true }));
    await bot.handleUpdate(cb('rl:o'));
    expect(sections).toHaveLength(5);
    jest.spyOn(players, 'getUser').mockResolvedValue({ user_id: 42, tutorial: {} });
    const b2 = new Bot('test-token', { botInfo: BOT_INFO });
    let s2 = null;
    b2.use((ctx, next) => { ctx.t = (k, p) => translate('ru', k, p); return next(); });
    b2.use(tutorialMiddleware({ database: { isEnabled: () => true } }));
    b2.on('message:text', (ctx) => { s2 = ctx.menuSections; });
    b2.api.config.use(async () => ({ ok: true, result: true }));
    await b2.handleUpdate(msg('🟢'));
    expect(s2).toEqual(['slime', 'work', 'items']);
  });

  test('sectionOfText: значок, с маркером, со словом для незрячих', () => {
    expect(sectionOfText('🗺')).toBe('map');
    expect(sectionOfText('🔸🗺')).toBe('map');
    expect(sectionOfText('🧠 АФК')).toBe('afk');
    expect(sectionOfText('привет')).toBeNull();
  });
});
