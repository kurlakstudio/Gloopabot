'use strict';

// Книги и теория (GDD §5.1.2, §5.3; техдизайн слоя 8, §2).
//
// Callback-данные: bk:o — экран книг; bk:lit — взять перк «Грамотность»; bk:r:<id> — прочесть;
//   bk:c:<id> — переписать; bk:w — написать (выбор навыка); bk:ws:<skill> — выбор вехи;
//   bk:wm:<skill>:<i> — написать книгу вехи i.

const { InlineKeyboard } = require('grammy');
const bookService = require('../services/bookService');
const { ActivityError } = require('../services/activityService');
const { escapeHtml } = require('../utils/html');
const { bookLine } = require('./book-view');
const { MILESTONES } = require('../constants/skills');
const { BOOKS } = require('../constants/books');

function registerBookHandlers(bot, { database, activity, showSection, currentSlime }) {
  async function edit(ctx, text, keyboard) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  async function withSlime(ctx, fn) {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    return fn(slime);
  }

  async function start(ctx, fn) {
    try {
      await fn();
    } catch (err) {
      if (!(err instanceof ActivityError)) throw err;
      const d = err.details || {};
      return ctx.answerCallbackQuery({
        text: ctx.t(`activity.error_${err.code}`, { theory: MILESTONES[d.theory] ?? '—', missing: (d.missing || []).map((k) => ctx.t(`item.${k}`)).join(', ') }),
        show_alert: true
      });
    }
    await ctx.answerCallbackQuery(ctx.t('action.started'));
    return showSection(ctx, 'slime', { edit: true });
  }

  async function show(ctx, slime) {
    const perks = await bookService.perksOf(database, slime.id);
    const literate = perks.has('literacy');
    const books = await bookService.booksOf(database, slime.id);
    const lines = [ctx.t('book.title')];
    const kb = new InlineKeyboard();
    if (literate) lines.push(ctx.t('book.literate'));
    else if (await bookService.literacyReady(database, slime.id)) {
      lines.push(ctx.t('book.literacy_ready'));
      kb.text(ctx.t('book.btn_literacy'), 'bk:lit').row();
    } else lines.push(ctx.t('book.literacy_locked', { milestone: MILESTONES[0] }));
    lines.push('', ctx.t('book.in_bag'));
    if (!books.length) lines.push(ctx.t('book.none'));
    for (const b of books) {
      lines.push(`• ${bookLine(ctx.t, b.attrs)}`);
      kb.text(ctx.t('book.btn_read', { skill: ctx.t(`skill.${b.attrs.skill}`), milestone: MILESTONES[b.attrs.milestone] }), `bk:r:${b.id}`);
      if (literate) kb.text(ctx.t('book.btn_copy'), `bk:c:${b.id}`);
      kb.row();
    }
    lines.push('', `<i>${ctx.t('book.hint', {
      write: Object.entries(BOOKS.write.cost).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', '),
      copy: Object.entries(BOOKS.copy.cost).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', ')
    })}</i>`);
    if (literate) kb.text(ctx.t('book.btn_write'), 'bk:w').row();
    kb.text(ctx.t('common.back'), 'm:slime');
    return edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery('bk:o', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    return show(ctx, slime);
  }));

  bot.callbackQuery('bk:lit', (ctx) => withSlime(ctx, async (slime) => {
    const ok = await database.transaction((db) => bookService.takeLiteracy(db, slime.id));
    await ctx.answerCallbackQuery(ctx.t(ok ? 'book.literacy_taken' : 'book.literacy_locked', { milestone: MILESTONES[0] }));
    return show(ctx, slime);
  }));

  bot.callbackQuery(/^bk:r:(\d+)$/, (ctx) => withSlime(ctx, (slime) => start(ctx, () => activity.startRead(slime.id, Number(ctx.match[1])))));
  bot.callbackQuery(/^bk:c:(\d+)$/, (ctx) => withSlime(ctx, (slime) => start(ctx, () => activity.startCopy(slime.id, Number(ctx.match[1])))));

  bot.callbackQuery('bk:w', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const list = await bookService.writable(database, slime.id);
    const skills = [...new Set(list.map((x) => x.skill))];
    const kb = new InlineKeyboard();
    for (const s of skills) kb.text(ctx.t(`skill.${s}`), `bk:ws:${s}`).row();
    kb.text(ctx.t('common.back'), 'bk:o');
    return edit(ctx, ctx.t(skills.length ? 'book.write_skill' : 'book.write_none', { milestone: MILESTONES[0] }), kb);
  }));

  bot.callbackQuery(/^bk:ws:([a-z_]+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const skill = ctx.match[1];
    const list = (await bookService.writable(database, slime.id)).filter((x) => x.skill === skill);
    const kb = new InlineKeyboard();
    for (const x of list) kb.text(ctx.t('book.btn_milestone', { milestone: MILESTONES[x.milestone] }), `bk:wm:${skill}:${x.milestone}`);
    kb.row().text(ctx.t('common.back'), 'bk:w');
    return edit(ctx, ctx.t('book.write_milestone', { skill: ctx.t(`skill.${skill}`) }), kb);
  }));

  bot.callbackQuery(/^bk:wm:([a-z_]+):(\d)$/, (ctx) => withSlime(ctx, (slime) => start(ctx, () => activity.startWrite(slime.id, ctx.match[1], Number(ctx.match[2])))));
}

module.exports = { registerBookHandlers };
