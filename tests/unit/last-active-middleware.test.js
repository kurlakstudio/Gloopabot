// last_active_at — из апдейтов самого игрока (баг альфы 2026-12-12: поле не писалось, DAU = 0).

const { Bot } = require('grammy');
const { lastActiveMiddleware } = require('../../src/middlewares/lastActive');
const players = require('../../src/repositories/players');

const BOT_INFO = { id: 1, is_bot: true, first_name: 'Gloopabot', username: 'Gloopabot', can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false };

function run(database, from) {
  const bot = new Bot('test-token', { botInfo: BOT_INFO });
  const handled = [];
  bot.use(lastActiveMiddleware({ database }));
  bot.on('message:text', (ctx) => { handled.push(ctx.message.text); });
  return bot.handleUpdate({ update_id: 1, message: { message_id: 1, date: 0, chat: { id: 42, type: 'private', first_name: 'A' }, from, text: 'привет' } })
    .then(() => handled);
}

describe('lastActiveMiddleware', () => {
  test('апдейт игрока отмечает активность и идёт дальше', async () => {
    const touch = jest.spyOn(players, 'touchActive').mockResolvedValue();
    const handled = await run({}, { id: 42, is_bot: false, first_name: 'A' });
    expect(touch).toHaveBeenCalledWith(expect.anything(), 42);
    expect(handled).toEqual(['привет']);
  });

  test('сбой базы не мешает ответу игроку', async () => {
    jest.spyOn(players, 'touchActive').mockRejectedValue(new Error('db down'));
    expect(await run({}, { id: 42, is_bot: false, first_name: 'A' })).toEqual(['привет']);
  });

  test('без базы и от ботов — не отмечает', async () => {
    const touch = jest.spyOn(players, 'touchActive').mockResolvedValue();
    await run({ isEnabled: () => false }, { id: 42, is_bot: false, first_name: 'A' });
    await run({}, { id: 7, is_bot: true, first_name: 'B' });
    expect(touch).not.toHaveBeenCalled();
  });
});

// Аналитика (GDD §12.2): первое действие за сутки МСК — daily_active с platform=bot, один раз.
describe('lastActiveMiddleware: daily_active', () => {
  const analytics = require('../../src/services/analytics');
  afterEach(() => { analytics._set(null); jest.restoreAllMocks(); });
  test('первое за сутки — событие и свойства игрока; не первое — ничего', async () => {
    const tracked = [];
    analytics._set({ track: (id, e, p) => tracked.push([id, e, p]), identify: () => {} });
    jest.spyOn(players, 'getUser').mockResolvedValue({ user_id: 42, language: 'ru' });
    jest.spyOn(players, 'touchActive').mockResolvedValueOnce({ firstToday: true }).mockResolvedValueOnce({ firstToday: false });
    await run({}, { id: 42, is_bot: false, first_name: 'A' });
    await run({}, { id: 42, is_bot: false, first_name: 'A' });
    expect(tracked).toEqual([[42, 'daily_active', { platform: 'bot' }]]);
  });
});
