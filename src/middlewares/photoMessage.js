'use strict';

/**
 * Кнопки под фото (экран «Карта» — картинка с подписью): у такого сообщения нет текста, и
 * editMessageText на нём падает. Для таких нажатий editMessageText заменяется на «удалить фото и
 * ответить текстом» — все переходы с карты на текстовые экраны работают без правок в обработчиках.
 */
function photoMessageMiddleware(ctx, next) {
  if (ctx.callbackQuery?.message?.photo) {
    ctx.editMessageText = async (text, other) => {
      try {
        await ctx.deleteMessage();
      } catch (err) {
        // Старое сообщение могло исчезнуть или быть старше 48 часов — просто отвечаем новым.
      }
      return ctx.reply(text, other);
    };
  }
  return next();
}

module.exports = { photoMessageMiddleware };
