'use strict';

// Колокол рода (GDD §3.5.11): bl:o — куда звать; bl:p:<место>[:<отметки>] — кого; bl:g:<место>:<отметки> — ударить.
// Место: m<id усадьбы> | w<id метки>.

const { InlineKeyboard } = require('grammy');
const players = require('../repositories/players');
const treasury = require('../repositories/treasury');
const bellService = require('../services/bellService');
const coords = require('../sim/coords');
const pickMask = require('../utils/pick-mask');
const { slimeLabel } = require('../sim/slime-tag');
const { escapeHtml } = require('../utils/html');
const { pick, untilText } = require('./screens');
const { BELL } = require('../constants/bell');
const { rallyManorLabel } = require('./building-view');

function registerBellHandlers(bot, { database, afk }) {
  async function edit(ctx, text, keyboard) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  async function withHouse(ctx, fn) {
    const house = await players.getHouseByUser(database, ctx.from.id);
    return house ? fn(house) : ctx.answerCallbackQuery(ctx.t('start.need_start'));
  }

  const pointName = (ctx, p) => (p.kind === 'manor'
    ? rallyManorLabel(ctx, p, pick(ctx.lang, p.name_ru, p.name_en))
    : ctx.t('decree.btn_point_waypoint', { name: p.name || pick(ctx.lang, p.name_ru, p.name_en) || '—', ...coords.params(p) }));

  bot.callbackQuery('bl:o', (ctx) => withHouse(ctx, async (house) => {
    await ctx.answerCallbackQuery();
    const now = new Date();
    const ready = await bellService.nextAt(database, house.id, now);
    const points = await bellService.points(database, house.id);
    const lines = [ctx.t('bell.title'), '', ctx.t('bell.hint', { hours: BELL.cooldownHours, wait: BELL.waitMinutes }), '',
      ctx.t('bell.cost', { n: BELL.cost.amount, coin: ctx.t(`item.${BELL.cost.coin}`), have: await treasury.count(database, house.id, BELL.cost.coin) })];
    const kb = new InlineKeyboard();
    if (ready) lines.push('', ctx.t('bell.cooldown', { left: untilText(ready, now) }));
    else if (!points.length) lines.push('', ctx.t('bell.no_points'));
    else {
      lines.push('', ctx.t('bell.pick_point'));
      for (const p of points) kb.text(pointName(ctx, p), `bl:p:${p.key}`).row();
    }
    kb.text(ctx.t('common.back'), 's:list');
    return edit(ctx, lines.join('\n'), kb);
  }));

  // Кого звать: по умолчанию — все, кто может; кто не пойдёт — строкой с причиной.
  bot.callbackQuery(/^bl:p:([mw]\d+)(?::([0-9a-z]+))?$/, (ctx) => withHouse(ctx, async (house) => {
    const key = ctx.match[1];
    const point = (await bellService.points(database, house.id)).find((p) => p.key === key);
    if (!point) return ctx.answerCallbackQuery({ text: ctx.t('bell.error_no_point'), show_alert: true });
    await ctx.answerCallbackQuery();
    const list = await bellService.candidates(database, house.id);
    const ids = list.map((x) => x.slime.id);
    const able = list.filter((x) => !x.reason);
    const all = pickMask.encode(ids, able.map((x) => x.slime.id));
    const mask = ctx.match[2] || all;
    const picked = pickMask.decode(ids, mask).filter((id) => able.some((x) => Number(x.slime.id) === id));
    const lines = [ctx.t('bell.pick_slimes', { point: escapeHtml(pointName(ctx, point)) })];
    if (list.length > able.length) lines.push('');
    for (const x of list.filter((y) => y.reason)) lines.push(`❌ ${escapeHtml(slimeLabel(x.slime))}: ${ctx.t(`bell.reason_${x.reason}`)}`);
    const kb = new InlineKeyboard();
    able.forEach((x, i) => {
      kb.text(`${picked.includes(Number(x.slime.id)) ? '✅' : '▫️'} ${slimeLabel(x.slime)}`, `bl:p:${key}:${pickMask.toggle(ids, mask, x.slime.id)}`);
      if (i % 2 === 1) kb.row();
    });
    kb.row();
    if (able.length > 1) kb.text(ctx.t(mask === all ? 'afk.btn_pick_none' : 'afk.btn_pick_all'), `bl:p:${key}:${mask === all ? '0' : all}`).row();
    if (picked.length) kb.text(ctx.t('bell.btn_ring', { n: picked.length, cost: BELL.cost.amount }), `bl:g:${key}:${mask}`).row();
    kb.text(ctx.t('common.back'), 'bl:o');
    return edit(ctx, lines.join('\n'), kb);
  }));

  bot.callbackQuery(/^bl:g:([mw]\d+):([0-9a-z]+)$/, (ctx) => withHouse(ctx, async (house) => {
    const ids = (await players.listSlimesOfHouse(database, house.id)).map((s) => s.id);
    let res;
    try {
      res = await afk.ringBell(house.id, ctx.match[1], pickMask.decode(ids, ctx.match[2]));
    } catch (err) {
      if (!(err instanceof bellService.BellError)) throw err;
      const left = err.details.readyAt ? untilText(err.details.readyAt) : '';
      return ctx.answerCallbackQuery({ text: ctx.t(`bell.error_${err.code}`, { left, n: BELL.cost.amount }), show_alert: true });
    }
    await ctx.answerCallbackQuery();
    const lines = [ctx.t('bell.rung', { n: res.called, point: escapeHtml(pointName(ctx, res.point)) })];
    if (res.failed) lines.push(ctx.t('bell.rung_failed', { n: res.failed }));
    return edit(ctx, lines.join('\n'), new InlineKeyboard().text(ctx.t('slimes.btn_list'), 's:list'));
  }));
}

module.exports = { registerBellHandlers };
