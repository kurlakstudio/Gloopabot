'use strict';

// Ручное действие выключает АФК (GDD §3.4: занятие выбирает либо игрок, либо слайм по поведению).
// Без этого АФК сразу после ручного шага возвращал слайма к сценарию — «отправляю, а он стоит»
// (баг 2026-12-08).

const players = require('../repositories/players');

// Кнопки, которые начинают занятие или путь слайма.
const MANUAL_ACTIONS = [
  /^s:mv:/, /^s:goto:/,                                  // шаг, путь
  /^a:(g|ga):/, /^a:sleep$/, /^a:bed:/, /^a:c:/, /^a:rp:/, /^a:hunt$/, /^r:\d+$/,  // сбор, сон, идти и спать, ремесло, починка, охота, рейд
  /^bk:(r|c|wm):/,                                       // книги
  /^st:w:/, /^lib:r:/, /^h:f:/, /^l:b:/,                 // город, наука, ферма, стройка
  /^rd:go:/,                                             // мощёные дороги
  /^p:a:/, /^p:pl:/, /^p:pa$/, /^wr:s$/,                 // нападение, разбой, отряд, осада
  /^f:(melee|ranged|block|flee)$/                        // ход в бою (баг 2026-12-12: самоиграйка «Задиры»
                                                         // бьётся с пнём бой за боем — выйти было нечем)
];

const isManualAction = (data) => MANUAL_ACTIONS.some((re) => re.test(data || ''));

function manualTakeover({ database, afk }) {
  return async (ctx, next) => {
    const data = ctx.callbackQuery?.data;
    if (ctx.from && isManualAction(data)) {
      const user = await players.getUser(database, ctx.from.id);
      const slime = user?.selected_slime_id ? await players.getSlime(database, user.selected_slime_id) : null;
      if (slime?.afk) {
        await afk.setAfk(slime.id, false);
        await ctx.reply(ctx.t('afk.manual_takeover', { name: slime.name }));
      }
      // Ручное действие: простой — заново, самоиграйка — выкл. (GDD §3.5.7).
      if (slime) await players.touchBusy(database, slime.id);
    }
    return next();
  };
}

module.exports = { manualTakeover, isManualAction, MANUAL_ACTIONS };
