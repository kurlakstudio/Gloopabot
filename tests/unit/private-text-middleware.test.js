// Текст из групп не доходит до обработчиков ввода (баг 2026-12-11: имя слайма взято из общего чата).
// Проверяется на настоящем grammY: middleware стоит перед обработчиками, как в index.js.

const { Bot } = require('grammy');
const { privateTextMiddleware } = require('../../src/middlewares/privateText');

const BOT_INFO = { id: 1, is_bot: true, first_name: 'Gloopabot', username: 'Gloopabot', can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false };

function makeBot() {
  const bot = new Bot('test-token', { botInfo: BOT_INFO });
  const seen = { text: [], commands: [], callbacks: [] };
  bot.use(privateTextMiddleware);
  bot.command('start', (ctx) => { seen.commands.push(ctx.chat.type); });
  bot.on('message:text', (ctx) => { seen.text.push({ chat: ctx.chat.type, text: ctx.message.text }); });
  bot.on('callback_query:data', (ctx) => { seen.callbacks.push(ctx.callbackQuery.data); });
  return { bot, seen };
}

let updateId = 0;
function textUpdate(chatType, text) {
  const chat = chatType === 'private' ? { id: 42, type: 'private', first_name: 'A' } : { id: -100, type: chatType, title: 'Мир' };
  const entities = text.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] : undefined;
  return { update_id: ++updateId, message: { message_id: updateId, date: 0, chat, from: { id: 42, is_bot: false, first_name: 'A' }, text, entities } };
}

describe('privateTextMiddleware', () => {
  test('обычный текст из группы и супергруппы до обработчиков не доходит', async () => {
    const { bot, seen } = makeBot();
    await bot.handleUpdate(textUpdate('supergroup', 'нифига экранный чтец спасибо'));
    await bot.handleUpdate(textUpdate('group', 'Тягучик'));
    expect(seen.text).toEqual([]);
  });

  test('текст из лички проходит как раньше (регрессия: ввод имени в личке)', async () => {
    const { bot, seen } = makeBot();
    await bot.handleUpdate(textUpdate('private', 'Тягучик'));
    expect(seen.text).toEqual([{ chat: 'private', text: 'Тягучик' }]);
  });

  test('команды в группе не режутся', async () => {
    const { bot, seen } = makeBot();
    await bot.handleUpdate(textUpdate('supergroup', '/start'));
    expect(seen.commands).toEqual(['supergroup']);
  });

  test('нажатия кнопок в группе проходят', async () => {
    const { bot, seen } = makeBot();
    await bot.handleUpdate({
      update_id: ++updateId,
      callback_query: { id: 'q', chat_instance: 'c', from: { id: 42, is_bot: false, first_name: 'A' }, data: 's:rename',
        message: { message_id: 1, date: 0, chat: { id: -100, type: 'supergroup', title: 'Мир' }, text: 'x' } }
    });
    expect(seen.callbacks).toEqual(['s:rename']);
  });
});
