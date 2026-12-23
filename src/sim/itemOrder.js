'use strict';

// Единый порядок вещей во всех списках (GDD §3.13.2): категория → название → качество (лучшее
// выше). Чистые функции: название на языке игрока даёт вызывающий.

const { ITEM_TYPES, FOODS } = require('../constants/items');

const CATEGORIES = Object.freeze(['food', 'gear', 'raw', 'other']);
/** Длиннее этого список показывает кнопки категорий. */
const FILTER_MIN = 8;

const typeOf = (it) => it.typeKey ?? it.type_key;

/** Категория вида: еда | снаряжение | сырьё | прочее (книги, хлам, монеты). */
function categoryOf(typeKey) {
  const kind = ITEM_TYPES[typeKey]?.kind;
  if (kind === 'gear') return 'gear';
  if (kind === 'junk') return 'other';
  if (FOODS[typeKey]) return 'food';
  return kind === 'resource' ? 'raw' : 'other';
}

/** Название без значка в начале — для сравнения по алфавиту. */
const bare = (name) => String(name).replace(/^[^\p{L}\p{N}]+/u, '');

/** Копия списка в едином порядке. nameOf(typeKey) — название на языке игрока. */
function sortItems(list, nameOf, lang = 'ru') {
  const rank = (it) => CATEGORIES.indexOf(categoryOf(typeOf(it)));
  return [...list].sort((a, b) => rank(a) - rank(b)
    || bare(nameOf(typeOf(a))).localeCompare(bare(nameOf(typeOf(b))), lang)
    || Number(b.quality || 0) - Number(a.quality || 0)
    || Number(a.id) - Number(b.id));
}

/** Категории списка для фильтра; мало вещей или одна категория — фильтр не нужен (пусто). */
function filterCategories(list) {
  if (list.length <= FILTER_MIN) return [];
  const has = new Set(list.map((it) => categoryOf(typeOf(it))));
  return has.size < 2 ? [] : CATEGORIES.filter((c) => has.has(c));
}

module.exports = { CATEGORIES, FILTER_MIN, categoryOf, sortItems, filterCategories };
