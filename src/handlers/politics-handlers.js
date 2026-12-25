'use strict';

// Карточки рода и страны, союзы, рейтинги (GDD §3.8.5–3.8.6; пожелания игроков R1–R3).
//
// Callback-данные: rl:h:<род>[:<откуда>] — карточка рода; rl:c:<род>[:<откуда>] — карточка его страны;
//   rl:als — союзы; rl:br:<род> → rl:brok:<род> — расторгнуть; rl:p:<вид>:<род> — предложить из карточки
//   (присяга — через вопрос: rl:pq:oath:<род>); rl:rt:<c|h>[:<страница>] — рейтинг; rl:f — найти род.
// Откуда: l — «Земля», als — «Союзы», c<род> — страна, rc<стр>/rh<стр> — рейтинг; иначе — «Страна».

const { InlineKeyboard } = require('grammy');
const players = require('../repositories/players');
const realm = require('../repositories/realm');
const politics = require('../services/politicsService');
const realmService = require('../services/realmService');
const { pendingInput } = require('../services/pendingInput');
const { DOTS } = require('../sim/relation');
const { ALLIANCE } = require('../constants/realm');
const { escapeHtml } = require('../utils/html');
const { pageOf } = require('./paging');
const { leftText } = require('./afk-view');
const { pick } = require('./screens');

const LIST_MAX = 10;      // земель и слаймов в карточке — дальше «…и ещё N»
const HOUSES_MAX = 20;    // родов-кнопок в карточке страны
const RATING_PAGE = 10;
const NAME_TTL_MS = 5 * 60 * 1000;

const houseText = (ctx, h) => (h?.name ? ctx.t('map.realm_house', { name: h.name }) : ctx.t('common.house_nameless_full'));
const countryText = (ctx, r) => (r.name ? `«${r.name}»` : houseText(ctx, r.ruler));

function backTo(from = '') {
  if (from === 'l') return 'l:open';
  if (from === 'als') return 'rl:als';
  const m = /^(c|rc|rh)(\d+)$/.exec(from);
  if (m) return m[1] === 'c' ? `rl:c:${m[2]}` : `rl:rt:${m[1][1]}:${m[2]}`;
  return 'rl:o';
}

/** «a, b, c и ещё N» — с экранированием. */
function listText(ctx, names) {
  const shown = names.slice(0, LIST_MAX).map(escapeHtml).join(', ');
  return names.length > LIST_MAX ? ctx.t('politics.more', { list: shown, n: names.length - LIST_MAX }) : shown;
}

function houseScreen(ctx, c, from, now = new Date()) {
  const e = (h) => escapeHtml(houseText(ctx, h));
  const lines = [ctx.t('politics.house_title', { house: e(c) }), `${DOTS[c.relation]} ${ctx.t(`politics.rel_${c.relation}`)}`, ''];
  if (!c.realm) lines.push(ctx.t('politics.no_realm'));
  else {
    lines.push(c.realm.rulerId === c.id
      ? ctx.t('politics.rules', { country: escapeHtml(countryText(ctx, c.realm)) })
      : ctx.t('politics.in_country', { country: escapeHtml(countryText(ctx, c.realm)), house: e(c.realm.ruler) }));
  }
  if (c.liege) lines.push(ctx.t(c.knight ? 'politics.knight_of' : 'politics.vassal_of', { house: e(c.liege) }));
  for (const t of c.titles) lines.push(ctx.t(`realm.title_${t.kind}`, { name: escapeHtml(pick(ctx.lang, t.name.ru, t.name.en)) }));
  lines.push(c.lands.length ? ctx.t('politics.lands', { n: c.lands.length, list: listText(ctx, c.lands.map((t) => pick(ctx.lang, t.name.ru, t.name.en))) }) : ctx.t('politics.no_lands'));
  lines.push(ctx.t('politics.slimes', { n: c.slimes.length, list: listText(ctx, c.slimes) }));
  if (c.allies.length) lines.push(ctx.t('politics.allies', { list: listText(ctx, c.allies.map((h) => houseText(ctx, h))) }));
  if (c.wars.length) lines.push(ctx.t('politics.wars', { list: listText(ctx, c.wars.map((w) => houseText(ctx, w.enemy))) }));
  if (c.alliance) lines.push('', c.alliance.endingAt ? ctx.t('politics.ally_ending', { left: leftText(ctx.t, new Date(c.alliance.endingAt), now) }) : ctx.t('politics.ally'));
  if (c.sent.length) lines.push('', ctx.t('politics.sent', { list: c.sent.map((k) => ctx.t(`politics.kind_${k}`)).join(', ') }));
  const kb = new InlineKeyboard();
  if (c.offers.includes('alliance')) kb.text(ctx.t('politics.btn_alliance'), `rl:p:alliance:${c.id}`).row();
  if (c.offers.includes('oath')) kb.text(ctx.t('politics.btn_oath'), `rl:pq:oath:${c.id}`).row();
  if (c.offers.includes('invite')) kb.text(ctx.t('politics.btn_invite'), `rl:p:invite:${c.id}`).row();
  for (const casus of c.casus) kb.text(ctx.t('politics.btn_war', { casus: ctx.t(`war.casus_${casus}`) }), `wr:dc:${casus}:${c.id}`).row();
  if (c.alliance && !c.alliance.endingAt) kb.text(ctx.t('politics.btn_break'), `rl:br:${c.id}`).row();
  if (c.realm) kb.text(ctx.t('politics.btn_country'), `rl:c:${c.realm.rulerId}`).row();
  kb.text(ctx.t('common.back'), backTo(from));
  return { text: lines.join('\n'), kb };
}

function countryScreen(ctx, c, from) {
  const e = (h) => escapeHtml(houseText(ctx, h));
  const lines = [
    ctx.t('politics.country_title', { country: escapeHtml(countryText(ctx, c)) }),
    c.own ? `${DOTS.ally} ${ctx.t('politics.country_own')}` : `${DOTS[c.relation]} ${ctx.t(`politics.country_${c.relation}`)}`, '',
    ctx.t('politics.ruler', { house: e(c.ruler) }), ctx.t('politics.country_lands', { n: c.lands })
  ];
  for (const t of c.titles.slice(0, LIST_MAX)) lines.push(`${ctx.t(`realm.title_${t.kind}`, { name: escapeHtml(pick(ctx.lang, t.name.ru, t.name.en)) })} — ${e(t.house)}`);
  lines.push('', ctx.t('politics.country_houses', { n: c.houses.length }));
  const kb = new InlineKeyboard();
  for (const h of c.houses.slice(0, HOUSES_MAX)) {
    kb.text(ctx.t(h.lands ? 'politics.btn_house_lands' : 'politics.btn_house_knight', { mark: h.ruler ? '👑' : h.lands ? '🏡' : '🛡', house: houseText(ctx, h), n: h.lands }), `rl:h:${h.id}:c${c.rulerId}`).row();
  }
  kb.text(ctx.t('common.back'), backTo(from));
  return { text: lines.join('\n'), kb };
}

function ratingScreen(ctx, r, tab, page) {
  const list = tab === 'c' ? r.countries : r.houses;
  const p = pageOf(list, page, RATING_PAGE);
  const lines = [ctx.t(tab === 'c' ? 'politics.rating_countries' : 'politics.rating_houses'), ''];
  if (!list.length) lines.push(ctx.t('politics.rating_empty'));
  const kb = new InlineKeyboard();
  p.items.forEach((x, i) => {
    const n = p.page * RATING_PAGE + i + 1;
    const name = tab === 'c' ? countryText(ctx, x) : houseText(ctx, x);
    lines.push(ctx.t(tab === 'c' ? (x.name ? 'politics.rating_country' : 'politics.rating_country_unnamed') : 'politics.rating_house', {
      n, name: escapeHtml(name), house: escapeHtml(houseText(ctx, tab === 'c' ? x.ruler : x)), lands: x.lands, title: tab === 'h' ? ctx.t(`politics.rank_${x.title}`) : ''
    }) + (x.own ? ' ⭐' : ''));
    kb.text(`${n}. ${name}`, tab === 'c' ? `rl:c:${x.rulerId}:rc${p.page}` : `rl:h:${x.id}:rh${p.page}`).row();
  });
  const mine = list.findIndex((x) => x.own);
  if (list.length) lines.push('', mine >= 0 ? ctx.t('politics.rating_mine', { n: mine + 1, total: list.length }) : ctx.t('politics.rating_out'));
  if (p.page > 0) kb.text('◀️', `rl:rt:${tab}:${p.page - 1}`);
  if (p.page < p.pages - 1) kb.text('▶️', `rl:rt:${tab}:${p.page + 1}`);
  kb.row().text(ctx.t(tab === 'c' ? 'politics.btn_tab_houses' : 'politics.btn_tab_countries'), `rl:rt:${tab === 'c' ? 'h' : 'c'}`).row().text(ctx.t('common.back'), 'rl:o');
  return { text: lines.join('\n'), kb };
}

function alliesScreen(ctx, list, canOffer, now = new Date()) {
  const lines = [ctx.t('politics.allies_title'), ''];
  if (!list.length) lines.push(ctx.t('politics.allies_none'));
  const kb = new InlineKeyboard();
  for (const a of list) {
    const house = houseText(ctx, a);
    lines.push(a.endingAt
      ? ctx.t('politics.allies_line_ending', { house: escapeHtml(house), left: leftText(ctx.t, new Date(a.endingAt), now) })
      : ctx.t('politics.allies_line', { house: escapeHtml(house) }));
    kb.text(`🏠 ${house}`, `rl:h:${a.id}:als`);
    if (!a.endingAt) kb.text(ctx.t('politics.btn_break'), `rl:br:${a.id}`);
    kb.row();
  }
  lines.push('', `<i>${ctx.t('politics.allies_hint', { hours: ALLIANCE.endHours })}</i>`);
  if (canOffer) kb.text(ctx.t('realm.btn_alliance'), 'rl:al').row();
  kb.text(ctx.t('common.back'), 'rl:o');
  return { text: lines.join('\n'), kb };
}

function registerPoliticsHandlers(bot, { database, edit, fail }) {
  const finding = pendingInput(database, 'house_find');

  /** Род игрока; нет — ответить «сначала /start» и вернуть null. */
  async function mine(ctx) {
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) await ctx.answerCallbackQuery(ctx.t('start.need_start'));
    return house;
  }
  /** Экран из данных load(house); данных нет (страна распалась) — сказать окном. */
  async function open(ctx, load, screen) {
    const house = await mine(ctx);
    if (!house) return undefined;
    const data = await load(house);
    if (!data) return ctx.answerCallbackQuery({ text: ctx.t('politics.gone'), show_alert: true });
    await ctx.answerCallbackQuery();
    const s = screen(data);
    return edit(ctx, s.text, s.kb);
  }
  const showAllies = async (ctx, house) => {
    const s = alliesScreen(ctx, await politics.alliancesOf(database, house.id), await realm.hasRealm(database, house.id) && !(await realm.isKnight(database, house.id)));
    return edit(ctx, s.text, s.kb);
  };

  bot.callbackQuery(/^rl:h:(\d+)(?::(\w+))?$/, (ctx) => open(ctx, (h) => politics.houseCard(database, h.id, Number(ctx.match[1])), (d) => houseScreen(ctx, d, ctx.match[2])));
  bot.callbackQuery(/^rl:c:(\d+)(?::(\w+))?$/, (ctx) => open(ctx, (h) => politics.countryCard(database, h.id, Number(ctx.match[1])), (d) => countryScreen(ctx, d, ctx.match[2])));
  bot.callbackQuery(/^rl:rt:(c|h)(?::(\d+))?$/, (ctx) => open(ctx, (h) => politics.ratings(database, h.id), (d) => ratingScreen(ctx, d, ctx.match[1], Number(ctx.match[2] || 0))));

  bot.callbackQuery('rl:als', async (ctx) => {
    const house = await mine(ctx);
    if (!house) return undefined;
    await ctx.answerCallbackQuery();
    return showAllies(ctx, house);
  });

  // Вопросы: расторгнуть союз и присягнуть — с последствиями словами.
  const ask = (ctx, key, yes) => open(ctx, (h) => politics.houseCard(database, h.id, Number(ctx.match[1])), (d) => ({
    text: ctx.t(`politics.${key}_confirm`, { house: escapeHtml(houseText(ctx, d)), hours: ALLIANCE.endHours }),
    kb: new InlineKeyboard().text(ctx.t(`politics.btn_${key}_yes`), `${yes}:${d.id}`).row().text(ctx.t('common.back'), `rl:h:${d.id}`)
  }));
  bot.callbackQuery(/^rl:br:(\d+)$/, (ctx) => ask(ctx, 'break', 'rl:brok'));
  bot.callbackQuery(/^rl:pq:oath:(\d+)$/, (ctx) => ask(ctx, 'oath', 'rl:p:oath'));

  bot.callbackQuery(/^rl:brok:(\d+)$/, async (ctx) => {
    const house = await mine(ctx);
    if (!house) return undefined;
    try {
      await database.transaction((db) => realmService.breakAlliance(db, house.id, Number(ctx.match[1]), new Date()));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('politics.break_done', { hours: ALLIANCE.endHours }));
    return showAllies(ctx, house);
  });

  bot.callbackQuery(/^rl:p:(oath|invite|alliance):(\d+)$/, async (ctx) => {
    const house = await mine(ctx);
    if (!house) return undefined;
    const id = Number(ctx.match[2]);
    try {
      await database.transaction((db) => realmService.propose(db, house.id, id, ctx.match[1]));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('realm.proposed'));
    const s = houseScreen(ctx, await politics.houseCard(database, house.id, id));
    return edit(ctx, s.text, s.kb);
  });

  bot.callbackQuery('rl:f', async (ctx) => {
    if (!(await mine(ctx))) return undefined;
    await ctx.answerCallbackQuery();
    await finding.set(ctx.from.id, { until: Date.now() + NAME_TTL_MS });
    return ctx.reply(ctx.t('politics.find_prompt'));
  });
  bot.on('message:text', async (ctx, next) => {
    const w = await finding.get(ctx.from.id);
    if (!w || w.until < Date.now() || ctx.message.text.startsWith('/')) return next();
    await finding.delete(ctx.from.id);
    const house = await players.getHouseByUser(database, ctx.from.id);
    const id = house && await realm.houseByLabel(database, ctx.message.text);
    if (!id) return ctx.reply(ctx.t('realm.error_not_found'));
    const s = houseScreen(ctx, await politics.houseCard(database, house.id, id));
    return edit(ctx, s.text, s.kb, { reply: true });
  });
}

module.exports = { registerPoliticsHandlers };
