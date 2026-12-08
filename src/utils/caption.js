'use strict';

const CAPTION_LIMIT = 1024;

/**
 * Подпись к фото в пределах лимита Telegram: лишние строки с конца заменяются на «…».
 * Режет только по границам строк — каждая строка экрана закрывает свои HTML-теги сама.
 * Длина считается по исходному HTML: это не меньше видимого текста, так что запас есть всегда.
 */
function fitCaption(text, limit = CAPTION_LIMIT) {
  if (text.length <= limit) return text;
  const lines = text.split('\n');
  const out = [];
  let len = 0;
  for (const line of lines) {
    const add = (out.length ? 1 : 0) + line.length;
    if (len + add + 2 > limit) break;
    out.push(line);
    len += add;
  }
  if (!out.length) return `${text.slice(0, limit - 1).replace(/<[^>]*$/, '')}…`;
  return `${out.join('\n')}\n…`;
}

module.exports = { fitCaption, CAPTION_LIMIT };
