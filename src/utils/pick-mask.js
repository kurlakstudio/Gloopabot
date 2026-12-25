'use strict';

// Выбор нескольких из короткого списка на кнопках: отметки — битовой маской в callback-данных
// (предел Telegram — 64 байта). Порядок списка — по id, чтобы новый слайм не сдвигал отметки.

const byId = (list) => [...list].sort((a, b) => Number(a) - Number(b));

/** Маска выбранных id из полного списка ids. */
function encode(ids, picked) {
  const set = new Set(picked.map(Number));
  return byId(ids).reduce((m, id, i) => (set.has(Number(id)) ? m + 2 ** i : m), 0).toString(36);
}

/** id по маске. */
function decode(ids, mask) {
  const m = BigInt(Number.isSafeInteger(parseInt(mask, 36)) ? parseInt(mask, 36) : 0);
  return byId(ids).filter((_, i) => (m >> BigInt(i)) & 1n).map(Number);
}

/** Маска, где id переключён. */
function toggle(ids, mask, id) {
  const cur = decode(ids, mask);
  return encode(ids, cur.includes(Number(id)) ? cur.filter((x) => x !== Number(id)) : [...cur, Number(id)]);
}

module.exports = { encode, decode, toggle };
