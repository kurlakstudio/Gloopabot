'use strict';

// Кнопки уведомлений помнят своего слайма (GDD §8.6): данные «…@<id>». Здесь метку снимаем,
// проверяем, что слайм — игрока, делаем его выбранным и передаём нажатие дальше без метки —
// все обработчики работают как раньше, но уже с нужным слаймом. Если выбор сменился, к первому
// всплывающему ответу обработчика добавляется «Выбран 🪵 Лесник».
// Метка «~» — сообщение с шуткой или сводка (GDD §8.1.3): экран приходит новым сообщением, а не поверх.

const players = require('../repositories/players');
const { untagData, slimeLabel } = require('../sim/slime-tag');

/** Правки сообщения под кнопкой → новые сообщения; удалять его тоже нельзя. */
function keepMessage(ctx) {
  ctx.editMessageText = (text, other) => ctx.reply(text, other);
  ctx.editMessageMedia = ({ media, ...caption }, other) => ctx.replyWithPhoto(media, { caption: caption.caption, parse_mode: caption.parse_mode, ...other });
  ctx.deleteMessage = async () => true;
}

function slimeTagMiddleware({ database }) {
  return async (ctx, next) => {
    const raw = ctx.callbackQuery?.data;
    const { data, slimeId, keep } = untagData(raw);
    if (!slimeId && !keep) return next();
    ctx.callbackQuery.data = data; // дальше — обычные обработчики
    if (keep) keepMessage(ctx);
    if (!slimeId) return next();
    const user = await players.getUser(database, ctx.from.id);
    const slime = await players.getSlime(database, slimeId);
    const house = user && await players.getHouseByUser(database, ctx.from.id);
    if (!slime || !house || slime.house_id !== house.id) {
      return ctx.answerCallbackQuery({ text: ctx.t('slimes.not_yours'), show_alert: true });
    }
    if (Number(user.selected_slime_id) !== Number(slime.id)) {
      await players.setSelectedSlime(database, ctx.from.id, slime.id);
      const note = ctx.t('slimes.switched', { name: slimeLabel(slime) });
      const answer = ctx.answerCallbackQuery.bind(ctx);
      let first = true;
      ctx.answerCallbackQuery = (arg) => {
        if (!first) return answer(arg);
        first = false;
        if (!arg) return answer(note);
        if (typeof arg === 'string') return answer(`${note}\n${arg}`);
        return answer({ ...arg, text: arg.text ? `${note}\n${arg.text}` : note });
      };
    }
    return next();
  };
}

module.exports = { slimeTagMiddleware };
