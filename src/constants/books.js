'use strict';

// Книги и теория (GDD §5.1.2, §5.3; техдизайн слоя 8, §2). Стартовые значения баланса.
// Книга вехи с номером i (0 — первая) открывает рост практики за MILESTONES[i].

const BOOKS = Object.freeze({
  write: { minutes: 120, cost: { papyrus: 3 } },       // оригинал: автор сам дошёл до вехи (папирус — с 2026-12-13)
  copy: { minutes: 60, cost: { papyrus: 1 } },         // переписка: дешевле, книга не тратится
  readMinutesPerMilestone: 30                          // чтение: 30 мин × номер вехи; книга исчезает
});

// Перки (GDD §5.3). Пока один: «Грамотность» — на первой вехе любого навыка.
const PERKS = Object.freeze({
  literacy: { requires: 'first_milestone' }
});

module.exports = { BOOKS, PERKS };
