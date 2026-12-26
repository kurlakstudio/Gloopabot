'use strict';

// Общие строки переименований бота (GDD §4.2): цена в просьбе ввести имя, «списано», ошибки ввода.

const { RenameError } = require('../services/renameService');
const { escapeHtml } = require('../utils/html');

/** «Бесплатно» или «цена … (в казне …)» — под просьбой ввести имя. */
const priceLine = (ctx, r) => (r.price ? ctx.t('rename.price', { n: r.price, have: r.have }) : ctx.t('rename.free'));
/** Приписка «списано» к сообщению об успехе; бесплатно — пусто. */
const paidLine = (ctx, price) => (price ? `\n${ctx.t('rename.paid', { n: price })}` : '');

/** Ошибка ввода имени. invalid и taken — ждём другое имя; нет денег или владение уже не наше — ждать нечего. */
async function renameFailed(ctx, err, keys, awaiting) {
  if (!(err instanceof RenameError)) throw err;
  if (!['invalid', 'taken'].includes(err.code)) await awaiting.delete(ctx.from.id);
  const { name, ...rest } = err.details;
  return ctx.reply(ctx.t(keys[err.code] || `rename.error_${err.code}`, { ...rest, ...(name ? { name: escapeHtml(name) } : {}) }), { parse_mode: 'HTML' });
}

module.exports = { priceLine, paidLine, renameFailed };
