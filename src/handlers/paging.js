'use strict';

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

/** Хвост callback-данных со страницей: на первой — пусто (старые кнопки без страницы работают как раньше). */
const pageSuffix = (page) => (page > 0 ? `:${page}` : '');

module.exports = { pageOf, pageSuffix };
