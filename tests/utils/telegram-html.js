// Проверка текста с parse_mode: 'HTML' так, как его разбирает Telegram: голый «<» вне
// разрешённых тегов даёт 400 «can't parse entities» (баг 2026-12-08: «пока в инвентаре < 20»).

const ALLOWED = /^<\/?(b|strong|i|em|u|ins|s|strike|del|code|pre|tg-spoiler|blockquote)>$|^<a href="[^"]*">$|^<\/a>$/;

/** @returns {string|null} описание ошибки или null, если HTML корректен */
function telegramHtmlError(text) {
  const tags = String(text).match(/<[^>]*>?/g) || [];
  for (const tag of tags) {
    if (!ALLOWED.test(tag)) return `недопустимый фрагмент «${tag}» в: ${text}`;
  }
  return null;
}

function assertTelegramHtml(text, extra) {
  if (extra?.parse_mode !== 'HTML') return;
  const err = telegramHtmlError(text);
  if (err) throw new Error(`Telegram отклонит HTML: ${err}`);
}

module.exports = { telegramHtmlError, assertTelegramHtml };
