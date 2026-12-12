'use strict';

// Война (GDD §3.8.5; техдизайн слоя 9, §3).
//
// Callback-данные: wr:o — войны рода; wr:d — объявить (поводы); wr:dc:<повод>:<род> — цель;
//   wr:dt:<повод>:<род>:<территория> — объявить; wr:j:<призыв>:<1|0> — ответить на призыв;
//   wr:p:<война> — предложить / принять мир; wr:s — осада на клетке.

const { InlineKeyboard } = require('grammy');
const players = require('../repositories/players');
const realm = require('../repositories/realm');
const war = require('../services/warService');
const { ActivityError } = require('../services/activityService');
const { escapeHtml } = require('../utils/html');
const { leftText } = require('./afk-view');
const { WAR } = require('../constants/war');

function registerWarHandlers(bot, { database, activity, showSection, currentSlime }) {
  async function edit(ctx, text, keyboard) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  async function fail(ctx, err) {
    if (err instanceof war.WarError) {
      return ctx.answerCallbackQuery({ text: ctx.t(`war.error_${err.code}`, { amount: err.details?.amount }), show_alert: true });
    }
    if (err instanceof ActivityError) return ctx.answerCallbackQuery({ text: ctx.t(`activity.error_${err.code}`), show_alert: true });
    throw err;
  }

  const label = (id, ctx) => realm.houseLabel(database, id, ctx.lang);
  const territoryName = async (id) => (await database.query('SELECT name_ru FROM territories WHERE id = $1', [id])).rows[0]?.name_ru || '?';

  async function show(ctx) {
    const house = await players.getHouseByUser(database, ctx.from.id);
    const now = new Date();
    const lines = [ctx.t('war.title'), ''];
    const kb = new InlineKeyboard();
    const wars = await war.activeWarsOf(database, house.id);
    if (!wars.length) lines.push(ctx.t('war.none'));
    for (const w of wars) {
      const enemy = w.side === 'attacker' ? w.defender_house_id : w.attacker_house_id;
      lines.push(ctx.t('war.line', {
        id: w.id, side: ctx.t(`war.side_${w.side}`), enemy: escapeHtml(await label(enemy, ctx)), casus: ctx.t(`war.casus_${w.casus}`),
        target: escapeHtml(await territoryName(w.target_territory_id)), day: w.day,
        cost: war.dayCost(w.day + 1), coin: ctx.t(`item.${WAR.cost.coin}`),
        away: leftText(ctx.t, new Date(new Date(w.last_presence_at).getTime() + WAR.knockedOutHours * 3600 * 1000), now)
      }));
      if (w.role === 'main') kb.text(ctx.t('war.btn_peace', { id: w.id }), `wr:p:${w.id}`).row();
    }
    for (const c of await war.pendingCalls(database, house.id)) {
      lines.push('', ctx.t(`war.call_${c.kind}`, { id: c.war_id, side: ctx.t(`war.side_${c.side}`) }));
      kb.text(ctx.t('war.btn_join'), `wr:j:${c.id}:1`).text(ctx.t('war.btn_refuse'), `wr:j:${c.id}:0`).row();
    }
    lines.push('', `<i>${ctx.t('war.hint', { hold: WAR.holdDays, hours: WAR.knockedOutHours, cost: WAR.cost.base, coin: ctx.t(`item.${WAR.cost.coin}`) })}</i>`);
    kb.text(ctx.t('war.btn_declare'), 'wr:d').row().text(ctx.t('common.back'), 'rl:o');
    return edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery('wr:o', async (ctx) => {
    await ctx.answerCallbackQuery();
    return show(ctx);
  });

  bot.callbackQuery('wr:d', async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    // Войны — у страны, а страна начинается с земли (GDD §3.8.4).
    if (!house || !(await realm.hasRealm(database, house.id))) return ctx.answerCallbackQuery({ text: ctx.t('realm.error_no_realm'), show_alert: true });
    await ctx.answerCallbackQuery();
    const options = await war.availableCasus(database, house.id);
    const kb = new InlineKeyboard();
    for (const o of options.slice(0, 15)) {
      kb.text(`${ctx.t(`war.casus_${o.casus}`)}: ${await label(o.againstHouseId, ctx)}`, `wr:dc:${o.casus}:${o.againstHouseId}`).row();
    }
    kb.text(ctx.t('common.back'), 'wr:o');
    return edit(ctx, ctx.t(options.length ? 'war.declare_title' : 'war.declare_none'), kb);
  });

  bot.callbackQuery(/^wr:dc:([a-z_]+):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const [, casus, defender] = ctx.match;
    const { rows } = await database.query('SELECT id, name_ru, name_en FROM territories WHERE owner_house_id = $1 ORDER BY id', [defender]);
    const kb = new InlineKeyboard();
    for (const t of rows) kb.text(ctx.lang === 'en' ? t.name_en : t.name_ru, `wr:dt:${casus}:${defender}:${t.id}`).row();
    kb.text(ctx.t('common.back'), 'wr:d');
    return edit(ctx, ctx.t(rows.length ? 'war.target_title' : 'war.target_none', { cost: war.dayCost(1), coin: ctx.t(`item.${WAR.cost.coin}`) }), kb);
  });

  bot.callbackQuery(/^wr:dt:([a-z_]+):(\d+):(\d+)$/, async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    const [, casus, defender, territory] = ctx.match;
    if (!house || !(await realm.hasRealm(database, house.id))) return ctx.answerCallbackQuery({ text: ctx.t('realm.error_no_realm'), show_alert: true });
    try {
      await database.transaction((db) => war.declare(db, house.id, { casus, defenderId: Number(defender), territoryId: Number(territory) }, new Date()));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('war.declared'));
    return show(ctx);
  });

  bot.callbackQuery(/^wr:j:(\d+):(1|0)$/, async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    try {
      await database.transaction((db) => war.respondCall(db, house.id, Number(ctx.match[1]), ctx.match[2] === '1'));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t(ctx.match[2] === '1' ? 'war.joined' : 'war.refused'));
    return show(ctx);
  });

  bot.callbackQuery(/^wr:p:(\d+)$/, async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    let done;
    try {
      done = await database.transaction((db) => war.proposePeace(db, house.id, Number(ctx.match[1]), new Date()));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t(done ? 'war.peace_made' : 'war.peace_sent'));
    return show(ctx);
  });

  bot.callbackQuery('wr:s', async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    try {
      await activity.startSiege(slime.id);
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('war.siege_started'));
    return showSection(ctx, 'work', { edit: true });
  });
}

module.exports = { registerWarHandlers };
