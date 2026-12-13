'use strict';

// Справочник (GDD §8.5): механики игры по разделам — по образцу библиотеки Farm-tg, без наград.
// Числа в текстах подставляются из констант, чтобы справочник не расходился с игрой.
// Callback-данные: g:o — список разделов; g:s:<key> — раздел. Команда /help.
// Разделы, их порядок и числа из констант — в src/views/guideView.js (сайт читает их же).

const { InlineKeyboard } = require('grammy');
const { SECTIONS } = require('../views/guideView'); // разделы и их числа — общие с сайтом (GDD §13.8)

function listScreen(ctx) {
  const kb = new InlineKeyboard();
  const keys = Object.keys(SECTIONS);
  keys.forEach((key, i) => {
    kb.text(ctx.t(`guide.title_${key}`), `g:s:${key}`);
    if (i % 2 === 1) kb.row();
  });
  if (keys.length % 2) kb.row();
  kb.text(ctx.t('common.back'), 'm:slime');
  return { text: ctx.t('guide.intro'), keyboard: kb };
}

function sectionScreen(ctx, key) {
  const keys = Object.keys(SECTIONS);
  const i = keys.indexOf(key);
  const text = `<b>${ctx.t(`guide.title_${key}`)}</b>\n\n${ctx.t(`guide.text_${key}`, SECTIONS[key](ctx.t))}`;
  const kb = new InlineKeyboard();
  if (i > 0) kb.text(`◀️ ${ctx.t(`guide.title_${keys[i - 1]}`)}`, `g:s:${keys[i - 1]}`);
  if (i < keys.length - 1) kb.text(`${ctx.t(`guide.title_${keys[i + 1]}`)} ▶️`, `g:s:${keys[i + 1]}`);
  kb.row().text(ctx.t('guide.btn_list'), 'g:o');
  return { text, keyboard: kb };
}

function registerGuideHandlers(bot) {
  async function edit(ctx, { text, keyboard }) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  bot.command('help', (ctx) => {
    const s = listScreen(ctx);
    return ctx.reply(s.text, { parse_mode: 'HTML', reply_markup: s.keyboard });
  });

  bot.callbackQuery('g:o', async (ctx) => {
    await ctx.answerCallbackQuery();
    return edit(ctx, listScreen(ctx));
  });

  bot.callbackQuery(/^g:s:(\w+)$/, async (ctx) => {
    const key = ctx.match[1];
    if (!SECTIONS[key]) return ctx.answerCallbackQuery();
    await ctx.answerCallbackQuery();
    return edit(ctx, sectionScreen(ctx, key));
  });
}

module.exports = { registerGuideHandlers, SECTIONS, listScreen, sectionScreen };
