'use strict';

// «📖 Последние дела» слайма (GDD §8.3): строки журнала с местным временем игрока.

const { InlineKeyboard } = require('grammy');
const players = require('../repositories/players');
const diaryService = require('../services/diaryService');
const { diaryText } = require('../sim/diary');
const { localTime, tzOffset } = require('../sim/digest');
const { escapeHtml } = require('../utils/html');

const offsetOf = async (db, ctx) => tzOffset(await players.getUser(db, ctx.from.id));

/** «23.12» по местному времени игрока. */
function dayText(at, offset) {
  const d = new Date(new Date(at).getTime() + offset * 60000);
  return `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Последнее дело свободного слайма для карточки: «🕐 14:20 — добыл: Ягоды ×3»; нет записей — ничего. */
async function lastDoneLines(db, ctx, slime) {
  if (slime.activity) return [];
  const [e] = await diaryService.recent(db, slime, 1);
  if (!e) return [];
  const offset = await offsetOf(db, ctx);
  const today = dayText(new Date(), offset) === dayText(e.at, offset);
  const time = `${today ? '' : `${dayText(e.at, offset)} `}${localTime(e.at, offset).text}`;
  return [ctx.t('diary.last', { time, text: diaryText(ctx.t, e, escapeHtml) })];
}

/** Экран «Последние дела»: по дням, новые сверху. addSwitcher — ряд слаймов рода. */
async function diaryScreen(db, ctx, slime, addSwitcher) {
  const list = await diaryService.recent(db, slime);
  const offset = await offsetOf(db, ctx);
  const lines = [ctx.t('diary.title', { name: escapeHtml(slime.name) })];
  if (!list.length) lines.push('', ctx.t('diary.empty'));
  let day = null;
  for (const e of list) {
    const d = dayText(e.at, offset);
    if (d !== day) lines.push('', `<b>${d}</b>`);
    day = d;
    lines.push(ctx.t('diary.line', { time: localTime(e.at, offset).text, text: diaryText(ctx.t, e, escapeHtml) }));
  }
  const kb = new InlineKeyboard();
  await addSwitcher(kb);
  kb.text(ctx.t('slime.btn_refresh'), 's:log').text(ctx.t('common.back'), 'm:slime');
  return { text: lines.join('\n'), keyboard: kb };
}

module.exports = { lastDoneLines, diaryScreen };
