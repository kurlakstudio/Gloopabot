'use strict';

// Несколько слаймов (GDD §8.6): кнопка уведомления помнит своего слайма — к callback-данным
// дописывается «@<id>». Общий обработчик (middlewares/slime-tag.js) снимает метку, делает этого
// слайма выбранным и передаёт нажатие обычным обработчикам. Чистые функции — без БД.

const TAG = '@';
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

/** Разобрать «data@id» → { data, slimeId } (без метки — slimeId null). */
function untagData(data) {
  const m = /^(.*)@(\d+)$/.exec(data || '');
  return m ? { data: m[1], slimeId: Number(m[2]) } : { data, slimeId: null };
}

module.exports = { slimeLabel, tagData, untagData, TAG };
