'use strict';

// Прямой обмен (GDD §6.1; техдизайн слоя 6, §6).
//
// Callback-данные: t:list — слаймы на клетке; t:new:<slimeId> — предложить обмен слайму на клетке; t:remote — передать
//   вдохновение на расстоянии (ввод имени слайма); t:v:<id> — экран сделки; t:add:<id> — что
//   положить; t:p:<id>:<itemId>:<1|all> — положить; t:ai:<id> — вдохновение из запаса;
//   t:pi:<id>:<type_key> — положить вдохновение; t:rm:<id>:<itemId> — забрать своё;
//   t:ok:<id> — подтвердить; t:x:<id> — отменить.

const { InlineKeyboard } = require('grammy');
const { pendingInput } = require('../services/pendingInput');
const { stackName, qualityMark, sortedItems } = require('./item-view');
const players = require('../repositories/players');
const items = require('../repositories/items');
const inspirationRepo = require('../repositories/inspiration');
const treasury = require('../repositories/treasury');
const { TradeError, tradable } = require('../services/tradeService');
const { escapeHtml } = require('../utils/html');
const { GEAR } = require('../constants/equipment');
const { shownDurability } = require('../sim/equipment');

const NAME_TTL_MS = 5 * 60 * 1000;

function itemLine(ctx, it) {
  const name = stackName(ctx, it);
  if (GEAR[it.type_key]) return ctx.t('trade.gear_line', { item: name, dur: shownDurability(it.durability) });
  return ctx.t('trade.item_line', { item: name, n: it.quantity });
}

/** Экран сделки для одной из сторон. */
function tradeScreen(ctx, v) {
  const lines = [
    ctx.t(v.trade.remote ? 'trade.title_remote' : 'trade.title', { me: escapeHtml(v.me.name), other: escapeHtml(v.other.name) }),
    '',
    ctx.t('trade.you_give', { mark: v.myOk ? '✅' : '⏳' }),
    ...(v.mine.length ? v.mine.map((i) => `• ${itemLine(ctx, i)}`) : [ctx.t('trade.nothing')]),
    '',
    ctx.t('trade.you_get', { mark: v.theirOk ? '✅' : '⏳' }),
    ...(v.theirs.length ? v.theirs.map((i) => `• ${itemLine(ctx, i)}`) : [ctx.t('trade.nothing')]),
    ''
  ];
  if (v.trade.status !== 'open') {
    lines.push(ctx.t(`trade.status_${v.trade.status}`));
    return { text: lines.join('\n'), keyboard: new InlineKeyboard().text(ctx.t('slime.btn_open'), 's:open') };
  }
  lines.push(`<i>${ctx.t(v.trade.remote ? 'trade.hint_remote' : 'trade.hint')}</i>`);
  const id = v.trade.id;
  const kb = new InlineKeyboard();
  if (!v.trade.remote) kb.text(ctx.t('trade.btn_add'), `t:add:${id}`);
  kb.text(ctx.t('trade.btn_add_insp'), `t:ai:${id}`).row();
  if (!v.trade.remote) kb.text(ctx.t('trade.btn_add_coins'), `t:ac:${id}`).row(); // монеты — из казны (GDD §4.4.1)
  for (const it of v.mine) kb.text(ctx.t('trade.btn_remove', { item: stackName(ctx, it) }), `t:rm:${id}:${it.id}`).row();
  if (!v.myOk) kb.text(ctx.t('trade.btn_confirm'), `t:ok:${id}`);
  kb.text(ctx.t('trade.btn_refresh'), `t:v:${id}`).row().text(ctx.t('trade.btn_cancel'), `t:x:${id}`);
  return { text: lines.join('\n'), keyboard: kb };
}

function registerTradeHandlers(bot, { database, trade, currentSlime }) {
  const awaitingName = pendingInput(database, 'trade_name'); // ник для удалённой сделки

  async function edit(ctx, { text, keyboard }, { reply = false } = {}) {
    if (reply) return ctx.reply(text, { parse_mode: 'HTML', reply_markup: keyboard });
    try {
      return await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
      return undefined;
    }
  }

  async function fail(ctx, err) {
    if (!(err instanceof TradeError)) throw err;
    return ctx.answerCallbackQuery({ text: ctx.t(`trade.error_${err.code}`), show_alert: true });
  }

  async function show(ctx, tradeId, opts) {
    const v = await trade.view(ctx.from.id, tradeId);
    return edit(ctx, tradeScreen(ctx, v), opts);
  }

  /** Выполнить действие и перерисовать сделку; ошибку — всплывающим сообщением. */
  async function act(ctx, tradeId, fn, okKey) {
    try {
      await fn();
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(okKey ? ctx.t(okKey) : undefined);
    return show(ctx, tradeId);
  }

  // ── Начать ─────────────────────────────────────────────────────────────────
  bot.callbackQuery(/^t:new:(\d+)$/, async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    let created;
    try {
      created = await trade.open(slime.id, Number(ctx.match[1]));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('trade.opened'));
    return show(ctx, created.id, { reply: true });
  });

  // Слаймы других родов на клетке — кому предложить обмен.
  bot.callbackQuery('t:list', async (ctx) => {
    await ctx.answerCallbackQuery();
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return undefined;
    const nearby = (await players.listSlimesAtCell(database, slime.q, slime.r, slime.id)).filter((s) => s.house_id !== slime.house_id);
    const kb = new InlineKeyboard();
    for (const s of nearby) kb.text(ctx.t('trade.btn_with', { name: s.name }), `t:new:${s.id}`).row();
    kb.text(ctx.t('common.back'), 'm:map');
    return edit(ctx, { text: ctx.t(nearby.length ? 'trade.list_title' : 'trade.list_empty'), keyboard: kb });
  });

  bot.callbackQuery('t:remote', async (ctx) => {
    await ctx.answerCallbackQuery();
    await awaitingName.set(ctx.from.id, Date.now() + NAME_TTL_MS);
    await ctx.reply(ctx.t('trade.remote_prompt'));
  });

  bot.on('message:text', async (ctx, next) => {
    const until = await awaitingName.get(ctx.from.id);
    if (!until || until < Date.now() || ctx.message.text.startsWith('/')) return next();
    await awaitingName.delete(ctx.from.id);
    const slime = await currentSlime(database, ctx.from.id);
    const target = await trade.findSlimeByName(ctx.message.text);
    if (!slime || !target) {
      return ctx.reply(ctx.t('trade.remote_not_found', { name: escapeHtml(ctx.message.text.slice(0, 40)) }), { parse_mode: 'HTML' });
    }
    try {
      const created = await trade.open(slime.id, target.id, { remote: true });
      return show(ctx, created.id, { reply: true });
    } catch (err) {
      if (!(err instanceof TradeError)) throw err;
      return ctx.reply(ctx.t(`trade.error_${err.code}`));
    }
  });

  // ── Экран и правка ──────────────────────────────────────────────────────────
  bot.callbackQuery(/^t:v:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    // Из уведомления (приглашение) — новым сообщением; с экрана сделки — на месте.
    const inPlace = ctx.callbackQuery?.message?.reply_markup?.inline_keyboard?.flat()
      .some((b) => b.callback_data === `t:x:${ctx.match[1]}` || b.callback_data === 's:open');
    try {
      return await show(ctx, Number(ctx.match[1]), { reply: !inPlace });
    } catch (err) {
      if (!(err instanceof TradeError)) throw err;
      return ctx.reply(ctx.t(`trade.error_${err.code}`));
    }
  });

  bot.callbackQuery(/^t:add:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const slime = await currentSlime(database, ctx.from.id);
    const inv = sortedItems(ctx, (await items.listInventory(database, slime.id)).filter(tradable));
    const id = ctx.match[1];
    const kb = new InlineKeyboard();
    for (const it of inv) {
      const name = stackName(ctx, it);
      kb.text(`${name} ×1`, `t:p:${id}:${it.id}:1`);
      if (it.quantity > 1) kb.text(`${name} ×${it.quantity}`, `t:p:${id}:${it.id}:all`);
      kb.row();
    }
    kb.text(ctx.t('common.back'), `t:v:${id}`);
    return edit(ctx, { text: ctx.t(inv.length ? 'trade.add_title' : 'trade.add_empty'), keyboard: kb });
  });

  bot.callbackQuery(/^t:p:(\d+):(\d+):(1|all)$/, (ctx) => act(ctx, Number(ctx.match[1]),
    () => trade.put(ctx.from.id, Number(ctx.match[1]), Number(ctx.match[2]), ctx.match[3] === 'all' ? Infinity : 1)));

  bot.callbackQuery(/^t:ai:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const house = await players.getHouseByUser(database, ctx.from.id);
    // Только вдохновение: монеты казны кладут отдельной кнопкой (GDD §4.4.1).
    const stock = house ? (await inspirationRepo.listStock(database, house.id)).filter((s) => s.type_key.startsWith('inspiration_')) : [];
    const id = ctx.match[1];
    const kb = new InlineKeyboard();
    for (const s of stock) kb.text(ctx.t('trade.insp_item', { item: ctx.t(`item.${s.type_key}`), n: s.quantity }), `t:pi:${id}:${s.type_key}`).row();
    kb.text(ctx.t('common.back'), `t:v:${id}`);
    return edit(ctx, { text: ctx.t(stock.length ? 'trade.insp_title' : 'trade.insp_empty'), keyboard: kb });
  });

  // Монеты из казны (GDD §4.4.1): сколько положить — 1, 5, 10, 50, 100 или все.
  bot.callbackQuery(/^t:ac:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const house = await players.getHouseByUser(database, ctx.from.id);
    const coins = house ? await treasury.coins(database, house.id) : {};
    const id = ctx.match[1];
    const kb = new InlineKeyboard();
    for (const [coin, have] of Object.entries(coins)) {
      const amounts = [...new Set([1, 5, 10, 50, 100].filter((n) => n < have).concat(have))];
      amounts.forEach((n, i) => {
        kb.text(ctx.t('trade.coin_amount', { item: ctx.t(`item.${coin}`), n }), `t:pc:${id}:${coin}:${n}`);
        if (i % 3 === 2) kb.row();
      });
      kb.row();
    }
    kb.text(ctx.t('common.back'), `t:v:${id}`);
    return edit(ctx, { text: ctx.t(Object.keys(coins).length ? 'trade.coins_title' : 'trade.coins_empty'), keyboard: kb });
  });

  bot.callbackQuery(/^t:pc:(\d+):(coin_[a-z]+):(\d+)$/, (ctx) => act(ctx, Number(ctx.match[1]),
    () => trade.putCoins(ctx.from.id, Number(ctx.match[1]), ctx.match[2], Number(ctx.match[3]))));

  bot.callbackQuery(/^t:pi:(\d+):([a-z0-9_]+)$/, (ctx) => act(ctx, Number(ctx.match[1]),
    () => trade.putInspiration(ctx.from.id, Number(ctx.match[1]), ctx.match[2])));

  bot.callbackQuery(/^t:rm:(\d+):(\d+)$/, (ctx) => act(ctx, Number(ctx.match[1]),
    () => trade.takeBack(ctx.from.id, Number(ctx.match[1]), Number(ctx.match[2]))));

  bot.callbackQuery(/^t:ok:(\d+)$/, async (ctx) => {
    let res;
    try {
      res = await trade.confirm(ctx.from.id, Number(ctx.match[1]));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t(res.done ? 'trade.done_short' : 'trade.confirmed'));
    return show(ctx, Number(ctx.match[1]));
  });

  bot.callbackQuery(/^t:x:(\d+)$/, async (ctx) => {
    try {
      await trade.cancel(ctx.from.id, Number(ctx.match[1]));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('trade.cancelled_short'));
    return show(ctx, Number(ctx.match[1]));
  });
}

module.exports = { registerTradeHandlers, tradeScreen };
