'use strict';

// «🏘 Владения рода» (GDD §8.7): все постройки и стройки рода, должности, склады и запас рода —
// из 🟢 Слайма, где бы ни стоял выбранный слайм.
//
// Callback-данные: ho:o — экран владений; ho:s:<id> — что лежит на складе (смотреть издалека);
//   ho:d:<id>[:<page>] — что выбросить; ho:dq:<id>:<itemId> — сколько; ho:dx:<id>:<itemId>:<n|all> — выбросить;
//   ho:a:<id> — что склад принимает; ho:at:<id>:<type> — переключить вид.
// Карточка постройки — h:bd:<id>, стройка — l:s:<id>, путь к ней — s:goto:b:<id>, взять/положить — h:st.

const { InlineKeyboard } = require('grammy');
const coords = require('../sim/coords');
const world = require('../repositories/world');
const realm = require('../repositories/realm');
const holdingsService = require('../services/holdingsService');
const houseService = require('../services/houseService');
const { holdingsOf } = require('../views/houseView');
const { sortedItems, stackLine, stackName, stackButton } = require('./item-view');
const { pageOf } = require('./paging');
const { escapeHtml } = require('../utils/html');
const { pick, untilText } = require('./screens');
const { slimeLabel } = require('../sim/slime-tag');
const { buildingLabel } = require('./building-view');

/** Сколько построек показать на одном экране (лимит длины сообщения Telegram). */
const MAX_BUILDINGS = 40;
/** Стопок на странице «Выбросить». */
const DISCARD_PAGE = 20;

function whereText(ctx, steps) {
  return steps === 0 ? ctx.t('holdings.here') : ctx.t('holdings.steps', { n: steps });
}

/** «🚨 Грабит 🪵 Лесник из рода «Слизни» — ещё 12:30» (разбойник из read-модели: name, emoji, houseName, endsAt). */
function raiderLine(ctx, x, now = new Date()) {
  return ctx.t('holdings.raider', {
    name: escapeHtml(slimeLabel(x)), house: escapeHtml(x.houseName || ctx.t('common.house_nameless')), left: untilText(x.endsAt, now)
  });
}

/** Строки постройки (из read-модели views/houseView.holdingsOf): сама постройка и её должность. */
function buildingLines(ctx, b) {
  const kind = buildingLabel(ctx, b);
  const params = { kind, pct: b.pct, where: whereText(ctx, b.steps), ...coords.params(b) };
  const out = [ctx.t(`holdings.line_${b.status}`, params) + (b.stalled ? ctx.t('holdings.stalled') : '')];
  for (const x of b.raiders || []) out.push(raiderLine(ctx, x)); // разбой идёт прямо сейчас (GDD §6.3.3)
  const j = b.job;
  if (j) {
    const post = ctx.t(`job.post_${j.post}`);
    if (j.slimeId) {
      const debt = j.debt > 0 ? ctx.t('holdings.worker_debt', { n: j.debt, coin: ctx.t(`item.${j.salaryCoin}`) }) : '';
      out.push(ctx.t('holdings.worker', { post, name: escapeHtml(j.workerName || '—'), hours: j.hours, quota: j.quota }) + debt);
    } else {
      out.push(ctx.t('holdings.vacancy', { post, n: j.apps }));
    }
  }
  return out;
}

function attentionLine(ctx, a) {
  const parts = [];
  if (a.neglected) parts.push(ctx.t('holdings.att_neglected', { n: a.neglected }));
  if (a.stalled) parts.push(ctx.t('holdings.att_stalled', { n: a.stalled }));
  if (a.applications) parts.push(ctx.t('holdings.att_applications', { n: a.applications }));
  if (a.debt) parts.push(ctx.t('holdings.att_debt', { n: a.debt }));
  return parts.length ? ctx.t('holdings.attention', { list: parts.join(' · ') }) : ctx.t('holdings.attention_ok');
}

/** «🧾 Содержание владений в неделю (🛤 дорог: N): …» — постройки и дороги рода (GDD §8.7); нечего платить — ''. */
function upkeepLine(ctx, o) {
  const list = Object.entries(o.upkeep || {}).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', ');
  if (!list) return '';
  return o.roads ? ctx.t('holdings.upkeep_total_roads', { list, n: o.roads }) : ctx.t('holdings.upkeep_total', { list });
}

/** Экран «Владения рода» из read-модели (та же, что у сайта, GDD §13.8): { text, keyboard }. */
async function holdingsScreen(db, ctx, slime, now = new Date()) {
  const o = await holdingsOf(db, slime, now);
  const lines = [ctx.t('holdings.title', { house: escapeHtml(await realm.houseLabel(db, slime.house_id, ctx.lang)) })];
  const kb = new InlineKeyboard();
  const total = o.territories.reduce((s, t) => s + t.buildings.length, 0);
  const upkeep = upkeepLine(ctx, o);
  if (!total) {
    lines.push('', ctx.t('holdings.empty'));
    if (upkeep) lines.push(upkeep); // у рода одни дороги — содержание всё равно видно
  } else {
    lines.push(attentionLine(ctx, o.attention));
    if (upkeep) lines.push(upkeep);
    let shown = 0;
    for (const t of o.territories) {
      if (shown >= MAX_BUILDINGS) break;
      lines.push('', ctx.t('holdings.territory', { name: escapeHtml(pick(ctx.lang, t.name.ru, t.name.en) || '—') }));
      for (const b of t.buildings) {
        if (shown >= MAX_BUILDINGS) break;
        shown += 1;
        lines.push(...buildingLines(ctx, b));
        const label = ctx.t('holdings.btn_building', { kind: buildingLabel(ctx, b, { html: false }), ...coords.params(b) });
        if (b.status === 'site') kb.text(`🏗 ${label}`, `l:s:${b.id}`).row();
        else if (b.status !== 'abandoned') kb.text(label, `h:bd:${b.id}`).row();
      }
    }
    if (total > shown) lines.push('', ctx.t('holdings.more', { n: total - shown }));
  }
  if (o.storages.length || o.coins.length) lines.push('', ctx.t('holdings.storages'));
  for (const s of o.storages) {
    const p = { n: s.types, max: s.max, ...coords.params(s) };
    lines.push(ctx.t('holdings.storage_line', { ...p, kind: buildingLabel(ctx, s) }));
    kb.text(ctx.t('holdings.btn_storage', { ...p, kind: buildingLabel(ctx, s, { html: false }) }), `ho:s:${s.id}`).row();
  }
  if (o.coins.length) {
    lines.push(ctx.t('holdings.coins', { list: o.coins.map((c) => `${ctx.t(`item.${c.typeKey}`)} ×${c.quantity}`).join(', ') }));
  }
  kb.text(ctx.t('common.back'), 'm:slime');
  return { text: lines.join('\n'), keyboard: kb };
}

/** Что лежит на складе рода — издалека только смотреть; на месте — «Взять / положить». */
async function storageScreen(db, ctx, slime, id) {
  const s = await holdingsService.storageOf(db, slime.house_id, id);
  if (!s) return null;
  const b = s.building;
  const lines = [ctx.t('holdings.storage_title', {
    kind: buildingLabel(ctx, b), n: new Set(s.content.map((i) => i.type_key)).size, max: s.max, ...coords.params(b)
  })];
  if (!s.content.length) lines.push(ctx.t('holdings.storage_empty'));
  for (const it of sortedItems(ctx, s.content)) lines.push(stackLine(ctx, it));
  const refused = b.refused || [];
  if (refused.length) lines.push('', ctx.t('holdings.refused_line', { list: refused.map((k) => ctx.t(`item.${k}`)).join(', ') }));
  const kb = new InlineKeyboard();
  if (s.content.length) kb.text(ctx.t('holdings.btn_discard'), `ho:d:${b.id}`);
  if (!houseService.storageOnly(b)) kb.text(ctx.t('holdings.btn_accept'), `ho:a:${b.id}`);
  kb.row();
  const here = await houseService.storageHere(db, slime, b.id);
  if (here) {
    kb.text(ctx.t('holdings.btn_storage_open'), `h:st:${b.id}`).row();
  } else {
    lines.push('', `<i>${ctx.t('holdings.storage_remote')}</i>`);
    if (Number(b.q) !== Number(slime.q) || Number(b.r) !== Number(slime.r)) kb.text(ctx.t('holdings.btn_goto'), `s:goto:b:${b.id}`).row();
  }
  kb.text(ctx.t('common.back'), 'ho:o');
  return { text: lines.join('\n'), keyboard: kb };
}

/** «🗑 Выбросить» — стопки склада кнопками, по страницам. */
async function discardScreen(db, ctx, slime, id, page = 0) {
  const s = await holdingsService.storageOf(db, slime.house_id, id);
  if (!s) return null;
  const list = sortedItems(ctx, s.content);
  const p = pageOf(list, page, DISCARD_PAGE);
  const lines = [ctx.t('holdings.discard_title', { kind: buildingLabel(ctx, s.building) })];
  if (!list.length) lines.push(ctx.t('holdings.storage_empty'));
  if (p.pages > 1) lines.push(ctx.t('house.storage_page', { page: p.page + 1, pages: p.pages, stacks: list.length }));
  const kb = new InlineKeyboard();
  for (const it of p.items) kb.text(stackButton(ctx, it, it.quantity), `ho:dq:${id}:${it.id}`).row();
  if (p.page > 0) kb.text('◀️', `ho:d:${id}:${p.page - 1}`);
  if (p.page < p.pages - 1) kb.text('▶️', `ho:d:${id}:${p.page + 1}`);
  kb.row().text(ctx.t('common.back'), `ho:s:${id}`);
  return { text: lines.join('\n'), keyboard: kb };
}

/** Сколько выбросить: 1, 10, 50 или всё — это и есть подтверждение. */
async function discardAskScreen(db, ctx, slime, id, itemId) {
  const s = await holdingsService.storageOf(db, slime.house_id, id);
  const it = s?.content.find((i) => Number(i.id) === itemId);
  if (!it) return null;
  const kb = new InlineKeyboard();
  for (const n of [1, 10, 50].filter((x) => x < it.quantity)) kb.text(`🗑 ×${n}`, `ho:dx:${id}:${it.id}:${n}`);
  kb.row().text(ctx.t('inventory.drop_all', { n: it.quantity }), `ho:dx:${id}:${it.id}:all`).row().text(ctx.t('common.back'), `ho:d:${id}`);
  return { text: ctx.t('holdings.discard_confirm', { item: stackName(ctx, it), n: it.quantity, kind: buildingLabel(ctx, s.building) }), keyboard: kb };
}

/** «⚙️ Что принимать» — переключатель на каждый вид еды, сырья и материалов. */
async function acceptScreen(db, ctx, slime, id) {
  const s = await holdingsService.storageOf(db, slime.house_id, id);
  if (!s || houseService.storageOnly(s.building)) return null;
  const kb = new InlineKeyboard();
  houseService.ACCEPT_KINDS.forEach((k, i) => {
    kb.text(`${houseService.storageAccepts(s.building, k) ? '✅' : '🚫'} ${ctx.t(`item.${k}`)}`, `ho:at:${id}:${k}`);
    if (i % 2) kb.row();
  });
  kb.row().text(ctx.t('common.back'), `ho:s:${id}`);
  return { text: ctx.t('holdings.accept_title', { kind: buildingLabel(ctx, s.building) }), keyboard: kb };
}

/**
 * «◀️ Назад» с карточки своей постройки: на чужой для слайма территории — во «Владения»
 * (пришли оттуда — «Земля» показала бы другую территорию), иначе — в «Землю».
 */
async function backTarget(db, slime, b) {
  if (Number(b.house_id) !== Number(slime.house_id)) return 'l:open';
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  return Number(cell?.territory_id) === Number(b.territory_id) ? 'l:open' : 'ho:o';
}

function registerHoldingsHandlers(bot, { database, currentSlime }) {
  async function edit(ctx, text, keyboard) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  bot.callbackQuery('ho:o', async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    await ctx.answerCallbackQuery();
    const s = await holdingsScreen(database, ctx, slime);
    return edit(ctx, s.text, s.keyboard);
  });

  /** Экран склада издалека: build(slime) — экран или null (склада или вещи уже нет). */
  async function show(ctx, build, missing = 'house.error_no_storage') {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    const s = await build(slime);
    if (!s) return ctx.answerCallbackQuery({ text: ctx.t(missing), show_alert: true });
    await ctx.answerCallbackQuery();
    return edit(ctx, s.text, s.keyboard);
  }
  /** Действие со складом; отказ — окном с причиной. @returns {null|{ slime, res }} */
  async function act(ctx, fn, done) {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) { await ctx.answerCallbackQuery(ctx.t('start.need_start')); return null; }
    try {
      const res = await database.transaction((db) => fn(db, slime));
      await ctx.answerCallbackQuery(done(res));
      return { slime, res };
    } catch (err) {
      if (!(err instanceof houseService.HouseError)) throw err;
      await ctx.answerCallbackQuery({ text: ctx.t(`house.error_${err.code}`), show_alert: true });
      return null;
    }
  }

  bot.callbackQuery(/^ho:s:(\d+)$/, (ctx) => show(ctx, (slime) => storageScreen(database, ctx, slime, Number(ctx.match[1]))));
  bot.callbackQuery(/^ho:d:(\d+)(?::(\d+))?$/, (ctx) => show(ctx, (slime) => discardScreen(database, ctx, slime, Number(ctx.match[1]), Number(ctx.match[2] || 0))));
  bot.callbackQuery(/^ho:dq:(\d+):(\d+)$/, (ctx) => show(ctx, (slime) => discardAskScreen(database, ctx, slime, Number(ctx.match[1]), Number(ctx.match[2])), 'house.error_no_item'));
  bot.callbackQuery(/^ho:a:(\d+)$/, (ctx) => show(ctx, (slime) => acceptScreen(database, ctx, slime, Number(ctx.match[1]))));
  bot.callbackQuery(/^ho:dx:(\d+):(\d+):(\d+|all)$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    const n = ctx.match[3] === 'all' ? Infinity : Number(ctx.match[3]);
    const r = await act(ctx, (db, slime) => houseService.discardFromStorage(db, slime, id, Number(ctx.match[2]), n),
      (res) => ctx.t('inventory.dropped', { item: ctx.t(`item.${res.typeKey}`), n: res.quantity }));
    const s = r && await discardScreen(database, ctx, r.slime, id);
    return s && edit(ctx, s.text, s.keyboard);
  });
  bot.callbackQuery(/^ho:at:(\d+):(\w+)$/, async (ctx) => {
    const [id, kind] = [Number(ctx.match[1]), ctx.match[2]];
    const r = await act(ctx, async (db, slime) => {
      const s = await holdingsService.storageOf(db, slime.house_id, id);
      if (!s) throw new houseService.HouseError('no_storage');
      const accept = !houseService.storageAccepts(s.building, kind);
      await houseService.setStorageAccept(db, slime.house_id, id, kind, accept);
      return accept;
    }, (accept) => ctx.t(accept ? 'holdings.accept_on' : 'holdings.accept_off', { item: ctx.t(`item.${kind}`) }));
    const s = r && await acceptScreen(database, ctx, r.slime, id);
    return s && edit(ctx, s.text, s.keyboard);
  });
}

module.exports = { registerHoldingsHandlers, holdingsScreen, storageScreen, backTarget, raiderLine, MAX_BUILDINGS };
