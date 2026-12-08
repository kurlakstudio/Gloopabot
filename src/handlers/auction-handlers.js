'use strict';

// Мировой аукцион земли и слаймов (GDD §7.1.1; техдизайн слоя 9, §2a).
//
// Callback-данные: au:o — лоты; au:l:<id> — лот; au:b:<id>:<дни> — ставка; au:x:<id> — снять;
//   выставить: au:n:<kind>:<id>:<старт>:<выкуп×>:<дни> («-» — ещё не выбрано; kind t|s).

const { InlineKeyboard } = require('grammy');
const players = require('../repositories/players');
const auction = require('../services/auctionService');
const { leftText } = require('./afk-view');
const { escapeHtml } = require('../utils/html');
const { pick } = require('./screens');
const { AUCTION } = require('../constants/realm');

const SHOWN = 10;

function lotName(ctx, l) {
  return l.kind === 'territory'
    ? ctx.t('auction.lot_territory', { name: escapeHtml(pick(ctx.lang, l.name_ru, l.name_en)) })
    : ctx.t('auction.lot_slime', { name: escapeHtml(l.slime_name) });
}

function registerAuctionHandlers(bot, { database }) {
  async function edit(ctx, text, keyboard) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  async function fail(ctx, err) {
    if (!(err instanceof auction.AuctionError)) throw err;
    return ctx.answerCallbackQuery({ text: ctx.t(`auction.error_${err.code}`, { min: err.details?.min, days: err.details?.days }), show_alert: true });
  }

  const stockLine = (ctx, counts) => ctx.t('auction.stock', {
    list: Object.entries(counts).filter(([, n]) => n > 0).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', ') || '—'
  });

  async function showList(ctx) {
    const house = await players.getHouseByUser(database, ctx.from.id);
    const now = new Date();
    const lots = await auction.openLots(database, now);
    const lines = [ctx.t('auction.title', { fee: AUCTION.fee * 100 }), '', stockLine(ctx, await auction.stockCounts(database, house.id)), ''];
    const kb = new InlineKeyboard();
    if (!lots.length) lines.push(ctx.t('auction.empty'));
    for (const l of lots.slice(0, SHOWN)) {
      lines.push(ctx.t('auction.line', {
        name: lotName(ctx, l), days: l.best_days || l.start_days, left: leftText(ctx.t, l.ends_at, now),
        state: ctx.t(l.best_days ? 'auction.has_bid' : 'auction.start_price')
      }));
      kb.text(lotName(ctx, l).replace(/<[^>]+>/g, ''), `au:l:${l.id}`).row();
    }
    kb.text(ctx.t('auction.btn_sell'), 'au:n:-:-:-:-:-').row().text(ctx.t('common.back'), 'm:slime');
    return edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery('au:o', async (ctx) => {
    await ctx.answerCallbackQuery();
    return showList(ctx);
  });

  async function showLot(ctx, id) {
    const house = await players.getHouseByUser(database, ctx.from.id);
    const l = (await auction.openLots(database, new Date())).find((x) => String(x.id) === String(id));
    if (!l) return showList(ctx);
    const min = auction.minBid(l);
    const lines = [
      lotName(ctx, l),
      ctx.t(l.best_days ? 'auction.best' : 'auction.start', { days: l.best_days || l.start_days }),
      l.buyout_days ? ctx.t('auction.buyout', { days: l.buyout_days }) : '',
      ctx.t('auction.ends', { left: leftText(ctx.t, l.ends_at, new Date()) }),
      '',
      stockLine(ctx, await auction.stockCounts(database, house.id)),
      `<i>${ctx.t('auction.bid_hint')}</i>`
    ].filter(Boolean);
    const kb = new InlineKeyboard();
    if (l.seller_house_id === house.id) {
      if (!l.best_house_id) kb.text(ctx.t('auction.btn_cancel'), `au:x:${l.id}`).row();
    } else {
      for (const step of AUCTION.steps) {
        const days = min + step - 1;
        if (l.buyout_days && days >= l.buyout_days) continue;
        kb.text(ctx.t('auction.btn_bid', { days }), `au:b:${l.id}:${days}`);
      }
      kb.row();
      if (l.buyout_days) kb.text(ctx.t('auction.btn_buyout', { days: l.buyout_days }), `au:b:${l.id}:${l.buyout_days}`).row();
    }
    kb.text(ctx.t('common.back'), 'au:o');
    return edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery(/^au:l:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    return showLot(ctx, ctx.match[1]);
  });

  bot.callbackQuery(/^au:b:(\d+):(\d+)$/, async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    let res;
    try {
      res = await database.transaction((db) => auction.bid(db, house.id, Number(ctx.match[1]), Number(ctx.match[2]), new Date()));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t(res.bought ? 'auction.bought' : 'auction.bid_done'));
    return res.bought ? showList(ctx) : showLot(ctx, ctx.match[1]);
  });

  bot.callbackQuery(/^au:x:(\d+)$/, async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    try {
      await database.transaction((db) => auction.cancel(db, house.id, Number(ctx.match[1]), new Date()));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('auction.cancelled'));
    return showList(ctx);
  });

  // ── Выставить: что → стартовая цена → выкуп → срок ──────────────────────────
  bot.callbackQuery(/^au:n:(.+)$/, async (ctx) => {
    const parts = ctx.match[1].split(':');
    if (parts.length !== 5) return ctx.answerCallbackQuery();
    const [kind, id, start, buyout, days] = parts;
    const house = await players.getHouseByUser(database, ctx.from.id);
    const data = (i, v) => `au:n:${parts.map((x, j) => (j === i ? v : x)).join(':')}`;
    const kb = new InlineKeyboard();
    let title;
    if (kind === '-') {
      title = ctx.t('auction.sell_what');
      const { rows: terr } = await database.query('SELECT id, name_ru, name_en FROM territories WHERE owner_house_id = $1 ORDER BY id', [house.id]);
      for (const t of terr) kb.text(`🏞 ${pick(ctx.lang, t.name_ru, t.name_en)}`, `au:n:t:${t.id}:-:-:-`).row();
      const slimes = await players.listSlimesOfHouse(database, house.id);
      if (slimes.length > 1) for (const s of slimes) kb.text(`🟢 ${s.name}`, `au:n:s:${s.id}:-:-:-`).row();
      if (!terr.length && slimes.length <= 1) title = ctx.t('auction.sell_nothing');
    } else if (start === '-') {
      title = ctx.t('auction.sell_start');
      AUCTION.starts.forEach((d, i) => { kb.text(ctx.t('auction.days', { n: d }), data(2, String(d))); if (i % 3 === 2) kb.row(); });
      kb.row();
    } else if (buyout === '-') {
      title = ctx.t('auction.sell_buyout');
      for (const m of AUCTION.buyouts) kb.text(m ? ctx.t('auction.days', { n: Number(start) * m }) : ctx.t('auction.no_buyout'), data(3, String(m)));
      kb.row();
    } else if (days === '-') {
      title = ctx.t('auction.sell_days');
      for (const d of AUCTION.days) kb.text(ctx.t('auction.days', { n: d }), data(4, String(d)));
      kb.row();
    } else {
      try {
        await database.transaction((db) => auction.list(db, house.id, {
          kind: kind === 't' ? 'territory' : 'slime', territoryId: kind === 't' ? Number(id) : null, slimeId: kind === 's' ? Number(id) : null,
          startDays: Number(start), buyoutDays: Number(buyout) ? Number(start) * Number(buyout) : null, days: Number(days), now: new Date()
        }));
      } catch (err) {
        return fail(ctx, err);
      }
      await ctx.answerCallbackQuery(ctx.t('auction.listed'));
      return showList(ctx);
    }
    await ctx.answerCallbackQuery();
    kb.text(ctx.t('common.back'), 'au:o');
    return edit(ctx, title, kb);
  });
}

module.exports = { registerAuctionHandlers };
