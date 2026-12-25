'use strict';

// Несколько слаймов (GDD §8.6): кнопка уведомления помнит своего слайма — к callback-данным
// дописывается «@<id>». Общий обработчик (middlewares/slime-tag.js) снимает метку, делает этого
// слайма выбранным и передаёт нажатие обычным обработчикам. Чистые функции — без БД.

const TAG = '@';
const KEEP = '~'; // кнопка сообщения, которое нельзя затирать экраном (шутка, сводка): «data~id» или «data~»
const MAX_CALLBACK = 64; // предел Telegram на callback_data (байты)

/** «🪵 Лесник» — значок и имя (без значка — просто имя). */
function slimeLabel(slime) {
  return slime?.emoji ? `${slime.emoji} ${slime.name}` : slime?.name;
}

/** Callback-данные кнопки с меткой слайма; уже помеченные и слишком длинные — как есть. */
function tagData(data, slimeId) {
  if (!slimeId || !data || data.includes(TAG)) return data;
  const tagged = `${data}${TAG}${slimeId}`;
  return Buffer.byteLength(tagged) <= MAX_CALLBACK ? tagged : data;
}

/** Кнопка сообщения с шуткой: нажатие ответит новым сообщением, а это останется (GDD §8.1.3). */
function keepData(data) {
  if (!data || data.includes(KEEP)) return data;
  const kept = /@\d+$/.test(data) ? data.replace(/@(\d+)$/, `${KEEP}$1`) : `${data}${KEEP}`;
  return Buffer.byteLength(kept) <= MAX_CALLBACK ? kept : data;
}

/** Разобрать «data@id» / «data~id» / «data~» → { data, slimeId, keep } (без метки — slimeId null). */
function untagData(data) {
  const m = /^(.*)([@~])(\d*)$/.exec(data || '');
  if (!m || (m[2] === TAG && !m[3])) return { data, slimeId: null, keep: false };
  return { data: m[1], slimeId: m[3] ? Number(m[3]) : null, keep: m[2] === KEEP };
}

module.exports = { slimeLabel, tagData, keepData, untagData, TAG, KEEP };
