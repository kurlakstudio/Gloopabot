'use strict';

// ПК и разбой (GDD §6.3; техдизайн слоя 8, §4).
//
// Callback-данные: p:list — на кого напасть на этой клетке; p:a:<slimeId> — напасть;
//   p:<melee|ranged|block|flee> — ход; p:r — обновить ожидание хода соперника; p:v — экран боя; p:pl:<buildingId> — разграбить;
//   p:pk — запрет ПК на своей земле (вкл/выкл).

const { InlineKeyboard } = require('grammy');
const players = require('../repositories/players');
const world = require('../repositories/world');
const land = require('../repositories/land');
const { PvpError } = require('../services/pvpService');
const { ActivityError } = require('../services/activityService');
const { renderPvp, houseTag } = require('./pvp-view');

const { peaceAt } = require('../services/realmPeace');

function registerPvpHandlers(bot, { database, pvp, activity, showSection, currentSlime }) {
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

  async function fail(ctx, err) {
    if (err instanceof PvpError) return ctx.answerCallbackQuery({ text: ctx.t(`pvp.error_${err.code}`, err.params), show_alert: true });
    if (err instanceof ActivityError) return ctx.answerCallbackQuery({ text: ctx.t(`activity.error_${err.code}`), show_alert: true });
    throw err;
  }

  bot.callbackQuery('p:list', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const now = new Date();
    const others = (await players.listSlimesAtCell(database, slime.q, slime.r, slime.id)).filter((s) => s.house_id !== slime.house_id);
    const peace = await peaceAt(database, slime); // роды своей страны на её земле — не цели (GDD §6.3.1)
    const nearby = [];
    for (const s of others) if (!(await peace(s.house_id))) nearby.push(s);
    const { rows: outlaws } = await database.query('SELECT slime_id FROM outlaws WHERE until > $1', [now]);
    const marked = new Set(outlaws.map((o) => o.slime_id));
    const cell = await world.getCellInfo(database, slime.q, slime.r);
    const t = cell.territory_id ? await land.getTerritory(database, cell.territory_id) : null;
    const kb = new InlineKeyboard();
    for (const s of nearby) kb.text(`${marked.has(s.id) ? '☠️ ' : ''}⚔️ ${s.name} ${houseTag(ctx.t, s.house_name, { html: false })}`, `p:a:${s.id}`).row();
    if (nearby.length) kb.text(ctx.t('party.btn_attack'), 'p:pa').row();
    kb.text(ctx.t('common.back'), 'm:work'); // «Напасть» — в «🔨 Делах» (GDD §6.3.1)
    const lines = [ctx.t(nearby.length ? 'pvp.list_title' : others.length ? 'pvp.list_none' : 'pvp.list_empty')];
    if (nearby.length < others.length) lines.push('', ctx.t('pvp.own_country_here'));
    if (t?.pk_forbidden) lines.push('', ctx.t('pvp.forbidden_here'));
    lines.push('', `<i>${ctx.t('pvp.list_hint')}</i>`);
    return edit(ctx, lines.join('\n'), kb);
  }));

  bot.callbackQuery(/^p:a:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    let res;
    try {
      res = await pvp.attack(slime.id, Number(ctx.match[1]));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('pvp.started'));
    const view = renderPvp(ctx.t, res.view);
    return ctx.reply(view.text, { parse_mode: 'HTML', reply_markup: view.keyboard });
  }));

  bot.callbackQuery(/^p:(melee|ranged|block|flee)$/, (ctx) => withSlime(ctx, async (slime) => {
    let res;
    try {
      res = await pvp.choose(slime.id, ctx.match[1]);
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(res.waiting ? ctx.t('pvp.waiting') : undefined);
    const view = renderPvp(ctx.t, res.view);
    return edit(ctx, view.text, view.keyboard);
  }));

  // «🔄 Обновить» в ожидании соперника: тот же экран с новым остатком, раунд прошёл — новый раунд с кнопками.
  bot.callbackQuery('p:r', (ctx) => withSlime(ctx, async (slime) => {
    const snap = await pvp.view(slime.id);
    if (!snap) {
      await ctx.answerCallbackQuery(ctx.t('pvp.error_not_fighting'));
      return showSection(ctx, 'slime', { edit: true });
    }
    await ctx.answerCallbackQuery();
    const view = renderPvp(ctx.t, snap);
    return edit(ctx, view.text, view.keyboard);
  }));

  bot.callbackQuery('p:v', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const snap = await pvp.view(slime.id);
    if (!snap) return showSection(ctx, 'slime', { edit: true });
    const view = renderPvp(ctx.t, snap);
    return ctx.reply(view.text, { parse_mode: 'HTML', reply_markup: view.keyboard });
  }));

  bot.callbackQuery(/^p:pl:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    try {
      await activity.startBanditry(slime.id, Number(ctx.match[1]));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('banditry.started'));
    return showSection(ctx, 'work', { edit: true });
  }));

  bot.callbackQuery('p:pk', (ctx) => withSlime(ctx, async (slime) => {
    const cell = await world.getCellInfo(database, slime.q, slime.r);
    const t = cell.territory_id ? await land.getTerritory(database, cell.territory_id) : null;
    const ok = t && await database.transaction((db) => pvp.setPkForbidden(db, slime, t.id, !t.pk_forbidden));
    await ctx.answerCallbackQuery(ok ? ctx.t(t.pk_forbidden ? 'pvp.pk_allowed' : 'pvp.pk_forbidden') : ctx.t('land.error_not_owner'));
    return ok ? edit(ctx, ctx.t(t.pk_forbidden ? 'pvp.pk_allowed' : 'pvp.pk_forbidden'), new InlineKeyboard().text(ctx.t('common.back'), 'l:acc')) : undefined;
  }));
}

module.exports = { registerPvpHandlers };
