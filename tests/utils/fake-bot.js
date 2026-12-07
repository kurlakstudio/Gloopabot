// Минимальный бот и контекст для интеграционных тестов обработчиков (как в slime-handlers.test.js).

const { translate } = require('../../src/locales');
const { assertTelegramHtml } = require('./telegram-html');

function createFakeBot() {
  const callbacks = [];
  const commands = {};
  const updates = {};
  return {
    command: (name, fn) => { commands[name] = fn; },
    hears: () => {},
    on: (filter, fn) => { (updates[filter] = updates[filter] || []).push(fn); },
    callbackQuery: (pattern, fn) => { callbacks.push({ pattern, fn }); },
    /** Команда с текстом сообщения, например sendCommand(ctx, 'refund', '/refund abc 1'). */
    async sendCommand(ctx, name, text = `/${name}`) {
      ctx.message = { ...(ctx.message || {}), text };
      return commands[name](ctx);
    },
    /** Текстовое сообщение: цепочка обработчиков 'message:text' с next(), как в grammY. */
    async sendText(ctx, text) {
      ctx.message = { ...(ctx.message || {}), text };
      const chain = updates['message:text'] || [];
      let i = 0;
      const next = async () => { const h = chain[i++]; if (h) await h(ctx, next); };
      await next();
    },
    /** Апдейт по фильтру grammY ('pre_checkout_query', 'message:successful_payment'). */
    async sendUpdate(ctx, filter) {
      for (const fn of updates[filter] || []) await fn(ctx, async () => {});
    },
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
    answerPreCheckoutQuery: async (ok, extra) => { out.preCheckout = { ok, extra }; },
    api: {
      sendInvoice: async (...args) => { out.invoices = [...(out.invoices || []), args]; },
      refundStarPayment: async (...args) => { out.refunds = [...(out.refunds || []), args]; },
      sendMessage: async (chatId, text) => { out.sent = [...(out.sent || []), { chatId, text }]; }
    },
    out
  };
}

function buttons(extra) {
  return extra.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
}

module.exports = { createFakeBot, createCtx, buttons };
