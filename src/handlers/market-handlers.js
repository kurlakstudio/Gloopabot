'use strict';

// Рынок (GDD §6.1; техдизайн слоя 7, §7). Всё — стоя на клетке рынка: цены видно только там.
//
// Callback-данные: mk:o — рынок на клетке; mk:b:<lotId>:<1|all> — купить; mk:my — мои лоты;
//   mk:tb:<lotId> — забрать свой лот; mk:col — забрать выручку; mk:cm — комиссия (владелец);
//   выставить: mk:s → mk:si:<itemId> → mk:sq:<itemId>:<q> → mk:sc:<itemId>:<q>:<coin#> →
//   mk:sp:<itemId>:<q>:<coin#>:<price>.

const { InlineKeyboard } = require('grammy');
const { stackName, qualityMark, sortedItems } = require('./item-view');
const items = require('../repositories/items');
const marketService = require('../services/marketService');
const settlementService = require('../services/settlementService');
const { leftText } = require('./afk-view');
const { MARKET } = require('../constants/buildings');

const LOTS_SHOWN = 10;
const next = (list, cur) => list[(list.indexOf(cur) + 1) % list.length];

function registerMarketHandlers(bot, { database, currentSlime }) {
  async function edit(ctx, text, keyboard) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  async function fail(ctx, err) {
    if (!(err instanceof marketService.MarketError)) throw err;
    const d = err.details || {};
    return ctx.answerCallbackQuery({
      text: ctx.t(`market.error_${err.code}`, { max: d.max, amount: d.amount, coin: d.coin ? ctx.t(`item.${d.coin}`) : undefined }),
      show_alert: true
    });
  }

  /** Слайм и рынок на его клетке; нет — всплывающее сообщение. */
  async function withMarket(ctx, fn) {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    let here;
    try {
      here = await marketService.marketHere(database, slime);
    } catch (err) {
      return fail(ctx, err);
    }
    return fn(slime, here.building);
  }

  // ── Рынок ───────────────────────────────────────────────────────────────────
  async function showMarket(ctx, slime, market) {
    const now = new Date();
    const lots = (await marketService.openLots(database, market.id, now)).filter((l) => l.seller_house_id !== slime.house_id);
    const acc = await marketService.account(database, market.id, slime.house_id);
    const lines = [ctx.t('market.title', { commission: marketService.commission(market) }), ''];
    const kb = new InlineKeyboard();
    if (!lots.length) lines.push(ctx.t('market.no_lots'));
    for (const l of lots.slice(0, LOTS_SHOWN)) {
      const item = stackName(ctx, l);
      const coin = ctx.t(`item.${l.coin}`);
      lines.push(ctx.t('market.lot_line', { item, n: l.quantity, price: l.price, coin, left: leftText(ctx.t, l.expires_at, now) }));
      kb.text(ctx.t('market.btn_buy', { item, n: 1, total: l.price }), `mk:b:${l.id}:1`);
      if (l.quantity > 1) kb.text(ctx.t('market.btn_buy', { item, n: l.quantity, total: l.price * l.quantity }), `mk:b:${l.id}:all`);
      kb.row();
    }
    if (lots.length > LOTS_SHOWN) lines.push(ctx.t('market.more', { n: lots.length - LOTS_SHOWN }));
    if (acc.length) {
      const list = acc.map((a) => `${ctx.t(`item.${a.coin}`)} ×${a.amount}`).join(', ');
      lines.push('', ctx.t('market.account', { list }));
      kb.text(ctx.t('market.btn_collect'), 'mk:col').row();
    }
    lines.push('', `<i>${ctx.t('market.hint', { days: MARKET.lotDays, fee: MARKET.listingFee * 100 })}</i>`);
    kb.text(ctx.t('market.btn_sell'), 'mk:s').text(ctx.t('market.btn_my'), 'mk:my').row();
    if (market.house_id === slime.house_id) kb.text(ctx.t('market.btn_commission', { n: marketService.commission(market) }), 'mk:cm').row();
    kb.text(ctx.t('market.btn_refresh'), 'mk:o').text(ctx.t('common.back'), 'm:map');
    return edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery('mk:o', (ctx) => withMarket(ctx, async (slime, market) => {
    await ctx.answerCallbackQuery();
    return showMarket(ctx, slime, market);
  }));

  bot.callbackQuery(/^mk:b:(\d+):(1|all)$/, (ctx) => withMarket(ctx, async (slime, market) => {
    let res;
    try {
      res = await database.transaction((db) => marketService.buy(db, slime, Number(ctx.match[1]), ctx.match[2] === 'all' ? Infinity : 1, new Date()));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('market.bought', { n: res.quantity, total: res.total }));
    return showMarket(ctx, slime, market);
  }));

  bot.callbackQuery('mk:col', (ctx) => withMarket(ctx, async (slime, market) => {
    try {
      await database.transaction((db) => marketService.collect(db, slime));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('market.collected'));
    return showMarket(ctx, slime, market);
  }));

  bot.callbackQuery('mk:cm', (ctx) => withMarket(ctx, async (slime, market) => {
    try {
      await database.transaction((db) => marketService.setCommission(db, slime, market.id, next(MARKET.commissions, marketService.commission(market))));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('notify.saved'));
    const fresh = (await database.query('SELECT * FROM buildings WHERE id = $1', [market.id])).rows[0];
    return showMarket(ctx, slime, fresh);
  }));

  // ── Мои лоты ────────────────────────────────────────────────────────────────
  async function showMine(ctx, slime, market) {
    const now = new Date();
    const lots = await marketService.houseLots(database, market.id, slime.house_id);
    const lines = [ctx.t('market.my_title', { n: lots.length, max: MARKET.lotsPerHouse }), ''];
    const kb = new InlineKeyboard();
    if (!lots.length) lines.push(ctx.t('market.my_empty'));
    for (const l of lots) {
      const item = stackName(ctx, l);
      const expired = new Date(l.expires_at) <= now;
      lines.push(ctx.t(expired ? 'market.my_expired' : 'market.my_line', {
        item, n: l.quantity, price: l.price, coin: ctx.t(`item.${l.coin}`), left: expired ? '' : leftText(ctx.t, l.expires_at, now)
      }));
      kb.text(ctx.t(expired ? 'market.btn_take_expired' : 'market.btn_take', { item }), `mk:tb:${l.id}`).row();
    }
    kb.text(ctx.t('common.back'), 'mk:o');
    return edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery('mk:my', (ctx) => withMarket(ctx, async (slime, market) => {
    await ctx.answerCallbackQuery();
    return showMine(ctx, slime, market);
  }));

  bot.callbackQuery(/^mk:tb:(\d+)$/, (ctx) => withMarket(ctx, async (slime, market) => {
    try {
      await database.transaction((db) => marketService.takeBack(db, slime, Number(ctx.match[1]), new Date()));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('market.taken'));
    return showMine(ctx, slime, market);
  }));

  // ── Выставить лот: вещь → сколько → металл → цена ────────────────────────────
  bot.callbackQuery('mk:s', (ctx) => withMarket(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const inv = sortedItems(ctx, await items.listInventory(database, slime.id));
    const kb = new InlineKeyboard();
    for (const it of inv) kb.text(`${stackName(ctx, it)} ×${it.quantity}`, `mk:si:${it.id}`).row();
    kb.text(ctx.t('common.back'), 'mk:o');
    return edit(ctx, ctx.t(inv.length ? 'market.sell_what' : 'market.sell_empty'), kb);
  }));

  async function stack(slime, itemId) {
    return (await items.listInventory(database, slime.id)).find((i) => String(i.id) === String(itemId)) || null;
  }

  bot.callbackQuery(/^mk:si:(\d+)$/, (ctx) => withMarket(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const it = await stack(slime, ctx.match[1]);
    if (!it) return undefined;
    const kb = new InlineKeyboard();
    for (const q of [...new Set([1, 5, 10, it.quantity])].filter((n) => n <= it.quantity)) kb.text(`×${q}`, `mk:sq:${it.id}:${q}`);
    kb.row().text(ctx.t('common.back'), 'mk:s');
    return edit(ctx, ctx.t('market.sell_qty', { item: stackName(ctx, it) }), kb);
  }));

  bot.callbackQuery(/^mk:sq:(\d+):(\d+)$/, (ctx) => withMarket(ctx, async () => {
    await ctx.answerCallbackQuery();
    const [, id, q] = ctx.match;
    const kb = new InlineKeyboard();
    MARKET.coins.forEach((c, i) => kb.text(ctx.t(`item.${c}`), `mk:sc:${id}:${q}:${i}`).row());
    kb.text(ctx.t('common.back'), `mk:si:${id}`);
    return edit(ctx, ctx.t('market.sell_coin'), kb);
  }));

  bot.callbackQuery(/^mk:sc:(\d+):(\d+):(\d)$/, (ctx) => withMarket(ctx, async (slime, market) => {
    await ctx.answerCallbackQuery();
    const size = await settlementService.sizeOf(database, market.territory_id);
    const [, id, q, c] = ctx.match;
    const coin = MARKET.coins[Number(c)];
    const kb = new InlineKeyboard();
    MARKET.prices.forEach((p, i) => {
      kb.text(ctx.t('market.price_btn', { price: p, fee: marketService.listingFee(Number(q), p, size) }), `mk:sp:${id}:${q}:${c}:${p}`);
      if (i % 2 === 1) kb.row();
    });
    kb.row().text(ctx.t('common.back'), `mk:sq:${id}:${q}`);
    return edit(ctx, ctx.t('market.sell_price', { coin: ctx.t(`item.${coin}`) }), kb);
  }));

  bot.callbackQuery(/^mk:sp:(\d+):(\d+):(\d):(\d+)$/, (ctx) => withMarket(ctx, async (slime, market) => {
    const [, id, q, c, price] = ctx.match;
    let res;
    try {
      res = await database.transaction((db) => marketService.listLot(db, slime, {
        itemId: Number(id), quantity: Number(q), coin: MARKET.coins[Number(c)], price: Number(price), now: new Date()
      }));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('market.listed', { fee: res.fee, coin: ctx.t(`item.${MARKET.coins[Number(c)]}`) }));
    return showMine(ctx, slime, market);
  }));
}

module.exports = { registerMarketHandlers };
