'use strict';

// Вдохновение и слаймы рода (GDD §7.1, §3.2; техдизайн слоя 5).
//
// Callback-данные: i:open — экран вдохновения выбранного слайма (i:new — новым сообщением); i:act:<type_key> — активировать;
//   i:auto — автопродление вкл/выкл; i:buy — выбор вида; i:inv:<type_key> — счёт Stars;
//   s:list — слаймы рода; s:sel:<id> — выбрать; s:new — новый слайм.
// Команды (только админам, остальным бот молчит — как в Farm-tg):
//   /refund <charge_id> <user_id>, /give_inspiration <user_id> <type_key> [n].

const coords = require('../sim/coords');
const { InlineKeyboard } = require('grammy');
const { SLIME_EMOJI, SLIME_EMOJI_ROWS, SLIME_EMOJI_SET, SLIMES_PAGE } = require('../constants/slimes');
const { summaryScreen, TABS: SUMMARY_TABS } = require('./summary-view');
const players = require('../repositories/players');
const world = require('../repositories/world');
const repo = require('../repositories/inspiration');
const tutorial = require('../services/tutorialService');
const insp = require('../sim/inspiration');
const { InspirationError } = require('../services/inspirationService');
const { uniqueRandomName } = require('../services/playerService');
const { inspirationText, leftText } = require('./afk-view');
const { escapeHtml } = require('../utils/html');
const { isAdmin } = require('../utils/admin');
const { translate } = require('../locales');
const { INSPIRATION_ITEMS } = require('../constants/inspiration');

const ITEM_KEYS = Object.keys(INSPIRATION_ITEMS).sort((a, b) => INSPIRATION_ITEMS[b].days - INSPIRATION_ITEMS[a].days);
const PAYLOAD_PREFIX = 'insp:';

/** «🪙 Медная монета ×12, …» или «нет». */
function coinList(ctx, coins) {
  const list = Object.entries(coins).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', ');
  return list || ctx.t('inspiration.stock_coins_none');
}

/** Экран «✨ Вдохновение»: срок выбранного слайма, автопродление, казна рода (монеты и вдохновение). */
async function inspirationScreen(db, ctx, slime, house) {
  const stock = await repo.listStock(db, house.id);
  const have = ITEM_KEYS.map((k) => ({ key: k, n: stock.find((s) => s.type_key === k)?.quantity || 0 }));
  const lines = [
    ctx.t('inspiration.title', { name: escapeHtml(slime.name) }),
    inspirationText(ctx.t, slime),
    ctx.t(slime.auto_renew ? 'inspiration.auto_on' : 'inspiration.auto_off'),
    '',
    ctx.t('inspiration.stock_title'),
    // Монеты — тоже в казне (GDD §4.4.1): одной строкой над вдохновением.
    ctx.t('inspiration.stock_coins', { list: coinList(ctx, await require('../repositories/treasury').coins(db, house.id)) }),
    have.some((h) => h.n)
      ? have.filter((h) => h.n).map((h) => ctx.t('inspiration.stock_line', { item: ctx.t(`item.${h.key}`), n: h.n })).join('\n')
      : ctx.t('inspiration.stock_empty'),
    '',
    `<i>${ctx.t(insp.testMode() ? 'inspiration.hint_test' : 'inspiration.hint')}</i>`
  ];
  const kb = new InlineKeyboard();
  for (const h of have.filter((x) => x.n)) kb.text(ctx.t('inspiration.btn_activate', { item: ctx.t(`item.${h.key}`) }), `i:act:${h.key}`).row();
  kb.text(ctx.t(slime.auto_renew ? 'inspiration.btn_auto_off' : 'inspiration.btn_auto_on'), 'i:auto');
  if (!insp.testMode()) kb.text(ctx.t('inspiration.btn_buy'), 'i:buy');
  kb.row();
  if (have.some((h) => h.n)) kb.text(ctx.t('trade.btn_remote'), 't:remote').row();
  kb.text(ctx.t('common.back'), 'm:slime');
  return { text: lines.join('\n'), keyboard: kb };
}

/** Экран «🔁 Слаймы»: слаймы рода, выбор, новый слайм. */
/**
 * Список слаймов рода страницами по SLIMES_PAGE (GDD §8.3): текст Telegram ограничен 4096 знаками,
 * у каждого слайма 4–5 строк. page — с нуля; страница с выбранным слаймом — по умолчанию.
 */
async function slimesScreen(db, ctx, user, house, status, { page = null } = {}) {
  const slimes = await players.listSlimesOfHouse(db, house.id);
  const pages = Math.max(1, Math.ceil(slimes.length / SLIMES_PAGE));
  const selectedPage = Math.floor(Math.max(0, slimes.findIndex((s) => s.id === user.selected_slime_id)) / SLIMES_PAGE);
  const cur = Math.min(pages - 1, Math.max(0, page ?? selectedPage));
  const lines = [house.name ? ctx.t('slimes.title_named', { house: escapeHtml(house.name) }) : ctx.t('slimes.title')];
  lines.push(ctx.t('slimes.count', { n: slimes.length, max: status.max }) + (pages > 1 ? ` · ${ctx.t('slimes.page', { page: cur + 1, pages })}` : ''), '');
  if (!house.name) lines.push(`<i>${ctx.t('slimes.house_unnamed')}</i>`, '');
  const kb = new InlineKeyboard();
  // У каждого — где он и чем занят, чтобы понимать, кто это (как на его экране).
  const { activityLine, pick, buildingsHereLine } = require('./screens');
  for (const s of slimes.slice(cur * SLIMES_PAGE, (cur + 1) * SLIMES_PAGE)) {
    const mark = s.id === user.selected_slime_id ? '🔸' : '🟢';
    const icon = s.emoji ? `${s.emoji} ` : ''; // значок слайма — чтобы различать (GDD §8.3)
    const cell = await world.getCellInfo(db, s.q, s.r);
    lines.push(`${mark} ${icon}<b>${escapeHtml(s.name)}</b>`); // «🧠 В АФК» — в строке занятия ниже (GDD §8.2)
    lines.push(ctx.t('slimes.where', {
      region: escapeHtml(pick(ctx.lang, cell?.region_ru, cell?.region_en) || '—'),
      territory: escapeHtml(pick(ctx.lang, cell?.territory_ru, cell?.territory_en) || '—'),
      terrain: ctx.t(`terrain.${cell?.terrain || 'field'}`), ...coords.params(s)
    }));
    // Постройки на этой клетке и чьи они (кварталы ратуши и шалаш — тоже).
    const builtHere = await buildingsHereLine(db, ctx, s);
    if (builtHere) lines.push(`   ${builtHere}`);
    lines.push(`   ${await activityLine(db, ctx, s, cell)}`);
    if (s.hold) lines.push(`   ${ctx.t('slime.hold_line')}`); // GDD §3.5.9
    lines.push(`   ${inspirationText(ctx.t, s)}`, '');
    kb.text(`${mark} ${icon}${s.name}`, `s:sel:${s.id}`).text(ctx.t('slimes.btn_emoji'), `s:em:${s.id}`).row();
  }
  if (pages > 1) {
    if (cur > 0) kb.text(ctx.t('slimes.btn_prev', { from: (cur - 1) * SLIMES_PAGE + 1, to: cur * SLIMES_PAGE }), `s:list:${cur - 1}`);
    if (cur < pages - 1) kb.text(ctx.t('slimes.btn_next', { from: (cur + 1) * SLIMES_PAGE + 1, to: Math.min(slimes.length, (cur + 2) * SLIMES_PAGE) }), `s:list:${cur + 1}`);
    kb.row();
  }
  lines.push('', ctx.t('slimes.next_title'));
  if (status.full) lines.push(ctx.t('slimes.next_full', { max: status.max }));
  else if (status.ok) lines.push(ctx.t('slimes.next_ready'));
  else {
    lines.push(ctx.t('slimes.next_mastered', { n: status.mastered, need: status.need, mark: status.mastered >= status.need ? '✅' : '▫️' }));
    lines.push(ctx.t('slimes.next_inspired', { mark: status.notInspired.length ? '▫️' : '✅' }));
    if (status.notInspired.length) lines.push(ctx.t('slimes.next_missing', { names: status.notInspired.map(escapeHtml).join(', ') }));
  }
  if (slimes.length > 1) kb.text(ctx.t('slimes.btn_summary'), 's:sum:where');
  kb.text(ctx.t('bell.btn_open'), 'bl:o').row(); // колокол (GDD §3.5.11)
  if (!status.full) kb.text(ctx.t('slimes.btn_new'), 's:new');
  kb.text(ctx.t('slimes.btn_house_name'), 's:hn').row().text(ctx.t('common.back'), 'm:slime');
  return { text: lines.join('\n'), keyboard: kb };
}

function registerInspirationHandlers(bot, { database, inspiration, showSection, currentSlime }) {
  async function edit(ctx, { text, keyboard }) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  async function load(ctx) {
    const slime = await currentSlime(database, ctx.from.id);
    const house = slime && await players.getHouseByUser(database, ctx.from.id);
    return slime && house ? { slime, house } : null;
  }

  async function showInspiration(ctx, { reply = false } = {}) {
    const found = await load(ctx);
    if (!found) return ctx.reply(ctx.t('start.need_start'));
    const screen = await inspirationScreen(database, ctx, found.slime, found.house);
    if (reply) return ctx.reply(screen.text, { parse_mode: 'HTML', reply_markup: screen.keyboard });
    return edit(ctx, screen);
  }

  async function showSlimes(ctx, opts = {}) {
    const user = await players.getUser(database, ctx.from.id);
    const house = user && await players.getHouseByUser(database, ctx.from.id);
    if (!house) return ctx.reply(ctx.t('start.need_start'));
    return edit(ctx, await slimesScreen(database, ctx, user, house, await inspiration.nextSlimeStatus(database, house.id), opts));
  }

  async function fail(ctx, err) {
    if (!(err instanceof InspirationError)) throw err;
    return ctx.answerCallbackQuery({ text: ctx.t(`inspiration.error_${err.code}`), show_alert: true });
  }

  // ── Экран вдохновения ───────────────────────────────────────────────────────
  // Путь новичка (GDD §9.2, шаг 6): заглянул в ✨ Вдохновение — шаг закрыт.
  const seen = (ctx) => database.transaction((db) => tutorial.complete(db, { userId: ctx.from.id, step: 'inspiration', platform: 'bot' }));

  bot.callbackQuery('i:open', async (ctx) => {
    await ctx.answerCallbackQuery();
    await seen(ctx);
    return showInspiration(ctx);
  });

  // Из уведомления — новым сообщением, чтобы его не затереть.
  bot.callbackQuery('i:new', async (ctx) => {
    await ctx.answerCallbackQuery();
    await seen(ctx);
    return showInspiration(ctx, { reply: true });
  });

  bot.callbackQuery(/^i:act:([a-z0-9_]+)$/, async (ctx) => {
    const found = await load(ctx);
    if (!found) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    try {
      const until = await inspiration.activate(ctx.from.id, found.slime.id, ctx.match[1]);
      await ctx.answerCallbackQuery(ctx.t('inspiration.activated', { left: leftText(ctx.t, until) }));
    } catch (err) {
      return fail(ctx, err);
    }
    return showInspiration(ctx);
  });

  bot.callbackQuery('i:auto', async (ctx) => {
    const found = await load(ctx);
    if (!found) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    try {
      await inspiration.setAutoRenew(ctx.from.id, found.slime.id, !found.slime.auto_renew);
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery();
    return showInspiration(ctx);
  });

  // ── Покупка за Stars ─────────────────────────────────────────────────────────
  bot.callbackQuery('i:buy', async (ctx) => {
    if (insp.testMode()) return ctx.answerCallbackQuery({ text: ctx.t('inspiration.buy_off_test'), show_alert: true });
    await ctx.answerCallbackQuery();
    const kb = new InlineKeyboard();
    for (const k of ITEM_KEYS) {
      kb.text(ctx.t('inspiration.btn_price', { item: ctx.t(`item.${k}`), price: INSPIRATION_ITEMS[k].price }), `i:inv:${k}`).row();
    }
    kb.text(ctx.t('common.back'), 'i:open');
    return edit(ctx, { text: ctx.t('inspiration.buy_title'), keyboard: kb });
  });

  bot.callbackQuery(/^i:inv:([a-z0-9_]+)$/, async (ctx) => {
    const key = ctx.match[1];
    const item = INSPIRATION_ITEMS[key];
    if (!item || insp.testMode()) return ctx.answerCallbackQuery();
    await ctx.answerCallbackQuery();
    const title = ctx.t('inspiration.invoice_title', { item: ctx.t(`item.${key}`) });
    await ctx.api.sendInvoice(ctx.chat?.id || ctx.from.id, title, ctx.t('inspiration.invoice_desc', { days: item.days }),
      `${PAYLOAD_PREFIX}${key}`, 'XTR', [{ label: title, amount: item.price }]);
  });

  bot.on('pre_checkout_query', async (ctx) => {
    const q = ctx.preCheckoutQuery;
    const key = q.invoice_payload.startsWith(PAYLOAD_PREFIX) ? q.invoice_payload.slice(PAYLOAD_PREFIX.length) : null;
    const item = key && INSPIRATION_ITEMS[key];
    const ok = Boolean(item) && !insp.testMode() && q.currency === 'XTR' && q.total_amount === item.price;
    console.log(`[PAYMENT] pre_checkout ${q.from.id} ${q.invoice_payload} ${q.total_amount} ${q.currency}: ${ok ? 'ok' : 'отказ'}`);
    if (ok) return ctx.answerPreCheckoutQuery(true);
    return ctx.answerPreCheckoutQuery(false, { error_message: ctx.t('inspiration.pay_unavailable') });
  });

  bot.on('message:successful_payment', async (ctx) => {
    const p = ctx.message.successful_payment;
    if (!p.invoice_payload.startsWith(PAYLOAD_PREFIX)) return;
    const typeKey = p.invoice_payload.slice(PAYLOAD_PREFIX.length);
    console.log(`[PAYMENT] Оплачено ${ctx.from.id} ${typeKey} ${p.total_amount} ${p.currency} ${p.telegram_payment_charge_id}`);
    const granted = await inspiration.grantPurchase({
      userId: ctx.from.id, typeKey, amount: p.total_amount, currency: p.currency, chargeId: p.telegram_payment_charge_id
    });
    if (!granted) return; // повтор апдейта — уже выдано
    // Трата Stars — в аналитику (правило CLAUDE.md «Economy», GDD §12.2).
    require('../services/analytics').analytics().track(ctx.from.id, require('../constants/analytics').EVENTS.starsSpent, { item: typeKey, stars: p.total_amount, platform: 'bot' });
    const kb = new InlineKeyboard().text(ctx.t('inspiration.btn_activate', { item: ctx.t(`item.${typeKey}`) }), `i:act:${typeKey}`)
      .row().text(ctx.t('inspiration.btn_open'), 'i:open');
    await ctx.reply(ctx.t('inspiration.bought', { item: ctx.t(`item.${typeKey}`) }), { parse_mode: 'HTML', reply_markup: kb });
  });

  // ── Админ-команды ───────────────────────────────────────────────────────────
  bot.command('refund', async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      console.log(`[PAYMENT] /refund от не-админа ${ctx.from.id}`);
      return;
    }
    const [chargeId, userId] = ctx.message.text.split(/\s+/).slice(1);
    if (!chargeId || !userId) return ctx.reply(ctx.t('inspiration.refund_format'));
    try {
      const res = await inspiration.refund(chargeId, userId, () => ctx.api.refundStarPayment(Number(userId), chargeId));
      if (!res.ok) return ctx.reply(ctx.t(`inspiration.refund_${res.reason}`));
      console.log(`[PAYMENT] Возврат ${chargeId} игроку ${userId}`);
      await ctx.reply(ctx.t('inspiration.refund_done', { charge: escapeHtml(chargeId), user: res.userId }), { parse_mode: 'HTML' });
      const user = await players.getUser(database, res.userId);
      await ctx.api.sendMessage(res.userId, translate(user?.language || 'ru', 'inspiration.refund_notify')).catch((err) => {
        console.error(`[PAYMENT] Не доставлено уведомление о возврате ${res.userId}:`, err.message);
      });
    } catch (err) {
      console.error(`[PAYMENT] Ошибка возврата ${chargeId}:`, err);
      await ctx.reply(ctx.t('inspiration.refund_error'));
    }
    return undefined;
  });

  bot.command('give_inspiration', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    const [userId, typeKey, n] = ctx.message.text.split(/\s+/).slice(1);
    const quantity = Math.max(1, Math.min(100, Number(n) || 1));
    try {
      await inspiration.give(Number(userId), typeKey, quantity);
      await ctx.reply(ctx.t('inspiration.given', { user: Number(userId), item: ctx.t(`item.${typeKey}`), n: quantity }));
    } catch (err) {
      if (!(err instanceof InspirationError)) throw err;
      await ctx.reply(ctx.t('inspiration.give_format'));
    }
  });

  // ── Слаймы рода ─────────────────────────────────────────────────────────────
  bot.callbackQuery(/^s:list(?::(\d+))?$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    return showSlimes(ctx, { page: ctx.match[1] === undefined ? null : Number(ctx.match[1]) });
  });

  // «📊 Сводка»: одна строка на слайма, вкладки (GDD §8.3).
  bot.callbackQuery(/^s:sum:([a-z]+)(?::(\d+))?$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const user = await players.getUser(database, ctx.from.id);
    const slime = user?.selected_slime_id && await players.getSlime(database, user.selected_slime_id);
    if (!slime || !SUMMARY_TABS.includes(ctx.match[1])) return undefined;
    return edit(ctx, await summaryScreen(database, ctx, slime, ctx.match[1], Number(ctx.match[2] || 0)));
  });

  bot.callbackQuery(/^s:sel:(\d+)$/, async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    const slime = house && await players.getSlime(database, Number(ctx.match[1]));
    if (!slime || slime.house_id !== house.id) return ctx.answerCallbackQuery(ctx.t('inspiration.error_not_found'));
    await players.setSelectedSlime(database, ctx.from.id, slime.id);
    await ctx.answerCallbackQuery(ctx.t('slimes.selected', { name: slime.name }));
    return showSection(ctx, 'slime', { edit: true, slime });
  });

  // Значок слайма: выбрать эмодзи из набора (или убрать).
  async function ownSlime(ctx, id) {
    const house = await players.getHouseByUser(database, ctx.from.id);
    const slime = house && await players.getSlime(database, Number(id));
    return slime && slime.house_id === house.id ? slime : null;
  }

  // Набор значков страницами по SLIME_EMOJI_SET (два набора по 64): s:em:<id> — набор 1, s:em:<id>:1 — набор 2.
  bot.callbackQuery(/^s:em:(\d+)(?::(\d+))?$/, async (ctx) => {
    const slime = await ownSlime(ctx, ctx.match[1]);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('inspiration.error_not_found'));
    await ctx.answerCallbackQuery();
    const sets = Math.ceil(SLIME_EMOJI.length / SLIME_EMOJI_SET);
    const set = Math.min(sets - 1, Number(ctx.match[2] || 0));
    const kb = new InlineKeyboard();
    // Ряд — тема (сбор, ремесло, стройка, торговля и наука, бой, путь и город, для души; во втором наборе — звери, птицы, море…).
    const rowLen = SLIME_EMOJI_ROWS[0].length;
    SLIME_EMOJI.slice(set * SLIME_EMOJI_SET, (set + 1) * SLIME_EMOJI_SET).forEach((e, j) => {
      const i = set * SLIME_EMOJI_SET + j; // кнопка хранит номер значка во всём наборе
      kb.text(e === slime.emoji ? `✅${e}` : e, `s:es:${slime.id}:${i}`);
      if (j % rowLen === rowLen - 1) kb.row();
    });
    kb.row();
    if (set > 0) kb.text(ctx.t('slimes.btn_emoji_set_prev', { n: set }), `s:em:${slime.id}:${set - 1}`);
    if (set < sets - 1) kb.text(ctx.t('slimes.btn_emoji_set_next', { n: set + 2 }), `s:em:${slime.id}:${set + 1}`);
    kb.row().text(ctx.t('slimes.btn_emoji_none'), `s:es:${slime.id}:-1`).row().text(ctx.t('common.back'), 's:list');
    return edit(ctx, { text: ctx.t('slimes.emoji_title', { name: escapeHtml(slime.name) }), keyboard: kb });
  });

  bot.callbackQuery(/^s:es:(\d+):(-1|\d+)$/, async (ctx) => {
    const slime = await ownSlime(ctx, ctx.match[1]);
    const i = Number(ctx.match[2]);
    if (!slime || (i >= 0 && !SLIME_EMOJI[i])) return ctx.answerCallbackQuery(ctx.t('inspiration.error_not_found'));
    await players.setSlimeEmoji(database, slime.id, i >= 0 ? SLIME_EMOJI[i] : null);
    await ctx.answerCallbackQuery(ctx.t('notify.saved'));
    return showSlimes(ctx);
  });

  bot.callbackQuery('s:new', async (ctx) => {
    const user = await players.getUser(database, ctx.from.id);
    if (!user) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    let slime;
    try {
      slime = await inspiration.createNextSlime(ctx.from.id, (db) => uniqueRandomName(db, user.language, Math.random));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery();
    await ctx.reply(ctx.t('slimes.born', { name: escapeHtml(slime.name) }), { parse_mode: 'HTML' });
    return showSection(ctx, 'slime', { slime });
  });
}

module.exports = { registerInspirationHandlers, inspirationScreen, slimesScreen };
