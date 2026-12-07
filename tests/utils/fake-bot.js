// Минимальный бот и контекст для интеграционных тестов обработчиков (как в slime-handlers.test.js).

const { translate } = require('../../src/locales');
const { assertTelegramHtml } = require('./telegram-html');

function createFakeBot() {
  const callbacks = [];
  return {
    command: () => {},
    hears: () => {},
    on: () => {},
    callbackQuery: (pattern, fn) => { callbacks.push({ pattern, fn }); },
    async sendCallback(ctx, data) {
      for (const { pattern, fn } of callbacks) {
        const match = typeof pattern === 'string' ? (pattern === data ? [data] : null) : data.match(pattern);
        if (match) { ctx.match = match; return fn(ctx); }
      }
      throw new Error(`Нет обработчика для ${data}`);
    }
  };
}

function createCtx(userId, lang = 'ru') {
  const out = { replies: [], edits: [], answers: [] };
  return {
    from: { id: userId, first_name: 'Тест', username: `u${userId}` },
    lang,
    t: (key, params) => translate(lang, key, params),
    reply: async (text, extra) => { assertTelegramHtml(text, extra); out.replies.push({ text, extra }); },
    editMessageText: async (text, extra) => { assertTelegramHtml(text, extra); out.edits.push({ text, extra }); },
    answerCallbackQuery: async (arg) => { out.answers.push(arg); },
    out
  };
}

function buttons(extra) {
  return extra.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
}

module.exports = { createFakeBot, createCtx, buttons };
