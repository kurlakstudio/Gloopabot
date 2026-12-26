'use strict';

// Мощёные дороги (GDD §3.9.10) — экран «🛤 Дороги» клетки слайма.
//
// Callback-данные: rd:o — экран; rd:go:<build|repair|break>:<dir> — построить, починить или
//   разрушить дорогу к соседней клетке в сторону dir.

const { InlineKeyboard } = require('grammy');
const coords = require('../sim/coords');
const { roadCost } = require('../sim/roads');
const { ROADS } = require('../constants/roads');
const roadsRepo = require('../repositories/roads');
const roadService = require('../services/roadService');
const { ActivityError } = require('../services/activityService');

function registerRoadHandlers(bot, { database, activity, showSection, currentSlime }) {
  async function withSlime(ctx, fn) {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    return fn(slime);
  }

  const stuff = (ctx, cost) => Object.entries(cost).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', ');

  bot.callbackQuery('rd:o', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const options = await roadService.optionsOf(database, slime);
    const n = await roadsRepo.countOfHouse(database, slime.house_id);
    const total = Object.fromEntries(Object.entries(ROADS.upkeep).map(([k, x]) => [k, x * n]));
    const lines = [
      ctx.t('road.title', coords.params(slime)),
      ctx.t('road.rules', { cost: stuff(ctx, ROADS.cost), repair: stuff(ctx, roadCost('repair')), upkeep: stuff(ctx, ROADS.upkeep) }),
      n ? ctx.t('road.house_total', { n, upkeep: stuff(ctx, total) }) : ctx.t('road.house_none'), ''
    ];
    const kb = new InlineKeyboard();
    for (const o of options) {
      if (!o.passable) continue; // река, горы, край карты — дороги туда не бывает
      const dir = ctx.t(`dir.${o.dir}`);
      lines.push(ctx.t(`road.line_${o.status || 'none'}`, { dir, terrain: ctx.t(`terrain.${o.terrain}`) }));
      if (o.op) kb.text(ctx.t(`road.btn_${o.op}`, { dir }), `rd:go:${o.op}:${o.dir}`).row();
    }
    if (!options.some((o) => o.op)) lines.push('', ctx.t('road.nothing'));
    kb.text(ctx.t('common.back'), 'l:open');
    try {
      await ctx.editMessageText(lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }));

  bot.callbackQuery(/^rd:go:(build|repair|break):(e|ne|nw|w|sw|se)$/, (ctx) => withSlime(ctx, async (slime) => {
    const [, op, dir] = ctx.match;
    try {
      await activity.startRoad(slime.id, op, dir);
    } catch (err) {
      if (!(err instanceof ActivityError)) throw err;
      const text = err.code === 'no_inputs' ? ctx.t('road.error_no_inputs', { cost: stuff(ctx, roadCost(op)) }) : ctx.t(`activity.error_${err.code}`);
      return ctx.answerCallbackQuery({ text, show_alert: true });
    }
    await ctx.answerCallbackQuery(ctx.t(`road.started_${op}`));
    return showSection(ctx, 'work', { edit: true });
  }));
}

module.exports = { registerRoadHandlers };
