'use strict';

const { CATEGORIES } = require('../sim/itemOrder');

// Постраничный показ длинных списков с кнопками. У инлайн-клавиатуры Telegram предел — 100 кнопок:
// лишние клиент обрезает, и пропадают кнопки внизу экрана (баг игрока 2026-12-16: на складе
// усадьбы десятки стопок по 3 кнопки, «нет кнопок действия»).

/**
 * Срез страницы. Номер вне диапазона прижимается к краю (после «взять» страница могла опустеть).
 * @returns {{ items: any[], page: number, pages: number }}
 */
function pageOf(list, page, size) {
  const pages = Math.max(1, Math.ceil(list.length / size));
  const cur = Math.min(Math.max(0, Number(page) || 0), pages - 1);
  return { items: list.slice(cur * size, (cur + 1) * size), page: cur, pages };
}

/**
 * Хвост callback-данных: страница и буква категории вещей («:2», «:0f»); первая страница без
 * фильтра — пусто (старые кнопки без хвоста работают как раньше).
 */
const pageSuffix = (page, cat = null) => (page > 0 || cat ? `:${page}${cat ? cat[0] : ''}` : '');

/** Разобрать хвост «2f» → { page: 2, cat: 'food' }. */
function parseTail(tail) {
  const m = /^(\d+)([fgro])?$/.exec(tail || '');
  return { page: m ? Number(m[1]) : 0, cat: m?.[2] ? CATEGORIES.find((c) => c[0] === m[2]) : null };
}

module.exports = { pageOf, pageSuffix, parseTail };
