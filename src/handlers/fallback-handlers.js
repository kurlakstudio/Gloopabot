'use strict';

// Последний обработчик текста: бот не молчит на непонятное сообщение — подсказывает кнопки
// (баг 2026-12-08: после перезапуска бот «забывал», что ждёт имя метки, и текст пропадал молча).

const { mainKeyboard } = require('../keyboards/main-keyboard');

function registerFallbackHandlers(bot) {
  bot.on('message:text', async (ctx) => {
    if (ctx.chat?.type && ctx.chat.type !== 'private') return undefined; // в группах (лента мира) — молчим
    const word = ctx.accessible ? (key) => ctx.t(`menu.${key}`) : null;
    return ctx.reply(ctx.t('common.unknown_text'), { reply_markup: mainKeyboard(null, word, ctx.menuSections) });
  });
}

module.exports = { registerFallbackHandlers };
