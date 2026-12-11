'use strict';

/**
 * Обычный текст в группе (лента мира, чат игроков) боту не адресован: дальше обработчиков его не
 * пускаем. Иначе ожидание ввода (имя слайма, метки, число…) хранится по игроку, а не по чату, и
 * бот брал первое же сообщение игрока в публичном чате (баг 2026-12-11: слайма назвали фразой из
 * общего чата). Команды («/…») и нажатия кнопок проходят как раньше; ожидание ввода не снимается —
 * игрок допишет ответ в личке.
 */
function privateTextMiddleware(ctx, next) {
  const text = ctx.message?.text;
  const type = ctx.chat?.type;
  if (typeof text === 'string' && type && type !== 'private' && !text.startsWith('/')) return undefined;
  return next();
}

module.exports = { privateTextMiddleware };
