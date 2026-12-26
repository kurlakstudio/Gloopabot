'use strict';

// Страна (GDD §3.8.3–3.8.4; техдизайн слоя 9, §2).
//
// Callback-данные: rl:o — экран страны; rl:oath / rl:inv — присягнуть / пригласить (имя рода
//   текстом); rl:leave → rl:leaveok — рыцарь уходит из страны; rl:rel:<houseId> — отпустить рыцаря;
//   rl:y:<id> / rl:n:<id> — принять / отклонить предложение; rl:tx:<vassalHouseId> —
//   следующая ставка налога вассалу; rl:sc — наука страны; rl:rn — название страны (правитель);
//   rl:by:<страница> — выкуп ничьих земель, rl:bq:<id> — спросить, rl:bk:<id> — купить (GDD §3.9.3a);
//   rl:nl:<страница> — названия владений, rl:nm:<титул>:<id> — переименовать владение (текстом, за монеты).

const { InlineKeyboard } = require('grammy');
const worldFeed = require('../services/worldFeedService');
const { pendingInput } = require('../services/pendingInput');
const players = require('../repositories/players');
const realm = require('../repositories/realm');
const realmService = require('../services/realmService');
const { escapeHtml } = require('../utils/html');
const { pick } = require('./screens');
const { TAX } = require('../constants/realm');
const { SLIME_NAME } = require('../constants/sim');
const { normalizeSlimeName } = require('../services/playerService');
const { KNOWLEDGE, SCIENCE } = require('../constants/science');
const knowledgeService = require('../services/knowledgeService');
const decreeService = require('../services/decreeService');
const { decreeName } = require('./decree-view');
const politics = require('../services/politicsService');
const { registerPoliticsHandlers } = require('./politics-handlers');

const renames = require('../services/renameService');
const seats = require('../services/seatService');
const { leftText } = require('./afk-view');
const { priceLine, paidLine, renameFailed } = require('./rename-view');

const LANDS_PAGE = 8;
const NAME_TTL_MS = 5 * 60 * 1000;
const next = (list, cur) => list[(list.indexOf(cur) + 1) % list.length];

function registerRealmHandlers(bot, { database, currentSlime }) {
  const awaiting = pendingInput(database, 'realm_name'); // { kind } — присяга, приглашение, союз

  async function edit(ctx, text, keyboard, { reply = false } = {}) {
    if (reply) return ctx.reply(text, { parse_mode: 'HTML', reply_markup: keyboard });
    try {
      return await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
      return undefined;
    }
  }

  /** Союзы, рейтинг и поиск рода — на экране страны у всех, и у безземельных (GDD §3.8.6). */
  const politicsRows = (ctx, kb, allies) => {
    if (allies != null) kb.text(ctx.t('politics.btn_allies', { n: allies }), 'rl:als');
    return kb.text(ctx.t('politics.btn_rating'), 'rl:rt:c').text(ctx.t('politics.btn_find'), 'rl:f').row();
  };

  async function show(ctx, opts) {
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) return ctx.reply(ctx.t('start.need_start'));
    const h = await realm.getHouse(database, house.id);
    const chain = await realm.liegeChain(database, house.id);
    const allies = await politics.alliancesOf(database, house.id);
    const lines = [ctx.t('realm.title', { house: escapeHtml(await realm.houseLabel(database, house.id, ctx.lang)) })];
    // Страна начинается с земли (GDD §3.8.4): у безземельного независимого рода — только
    // подсказка, присяга и ответ на приглашения.
    if (!(await realm.hasRealm(database, house.id))) {
      lines.push('', ctx.t('realm.no_realm'));
      const kb = new InlineKeyboard();
      for (const inv of await realmService.pendingFor(database, house.id)) {
        if (inv.kind !== 'invite') continue;
        lines.push('', ctx.t('realm.pending_invite', { house: escapeHtml(await realm.houseLabel(database, inv.liege_house_id, ctx.lang)) }));
        kb.text(ctx.t('realm.btn_accept'), `rl:y:${inv.id}`).text(ctx.t('realm.btn_decline'), `rl:n:${inv.id}`).row();
      }
      kb.text(ctx.t('realm.btn_oath'), 'rl:oath').row();
      politicsRows(ctx, kb, allies.length || null).text(ctx.t('common.back'), 'm:slime');
      return edit(ctx, lines.join('\n'), kb, opts);
    }
    // Рыцарь (GDD §3.8.3–3.8.4): вассал без земли — страна, господин, правитель и «Покинуть страну».
    if (await realm.isKnight(database, house.id)) {
      const country = await realm.realmName(database, house.id);
      lines.push(ctx.t('realm.knight_title', { house: escapeHtml(await realm.houseLabel(database, chain[0].id, ctx.lang)) }));
      lines.push(country ? ctx.t('realm.country', { name: escapeHtml(country) }) : ctx.t('realm.country_unnamed'));
      lines.push(ctx.t('realm.ruler', { house: escapeHtml(await realm.houseLabel(database, chain[chain.length - 1].id, ctx.lang)) }));
      lines.push('', `<i>${ctx.t('realm.knight_hint')}</i>`);
      const kb = new InlineKeyboard().text(ctx.t('realm.btn_leave'), 'rl:leave').row();
      politicsRows(ctx, kb, allies.length || null).text(ctx.t('common.back'), 'm:slime');
      return edit(ctx, lines.join('\n'), kb, opts);
    }
    // Название страны (GDD §3.8.3): задаёт правитель, видят все роды страны.
    const country = await realm.realmName(database, house.id);
    lines.push(country ? ctx.t('realm.country', { name: escapeHtml(country) }) : ctx.t(chain.length ? 'realm.country_unnamed' : 'realm.country_unnamed_ruler'), '');
    if (!chain.length) lines.push(ctx.t('realm.ruler_self'));
    else {
      lines.push(ctx.t('realm.liege', { house: escapeHtml(await realm.houseLabel(database, chain[0].id, ctx.lang)), rate: h.tax_rate }));
      lines.push(ctx.t('realm.ruler', { house: escapeHtml(await realm.houseLabel(database, chain[chain.length - 1].id, ctx.lang)) }));
    }
    const titles = await realm.titlesOf(database, house.id);
    // Баронство — сама своя территория (GDD §3.8.3): кто владеет землёй, тот барон.
    const { rows: baronies } = await database.query(
      'SELECT name_ru, name_en FROM territories WHERE owner_house_id = $1 ORDER BY id', [house.id]
    );
    const all = [
      ...titles.map((t) => ctx.t(`realm.title_${t.kind}`, { name: escapeHtml(pick(ctx.lang, t.name_ru, t.name_en)) })),
      ...baronies.map((t) => ctx.t('realm.title_barony', { name: escapeHtml(pick(ctx.lang, t.name_ru, t.name_en)) }))
    ];
    lines.push('', ctx.t('realm.titles'));
    lines.push(all.length ? all.join('\n') : ctx.t('realm.none'));
    const kb = new InlineKeyboard();
    const vassals = await realm.directVassals(database, house.id);
    lines.push('', ctx.t('realm.vassals'));
    if (!vassals.length) lines.push(ctx.t('realm.none'));
    for (const v of vassals) {
      const label = await realm.houseLabel(database, v.id, ctx.lang);
      // Рыцарь (без земли): налога нет, только служба; его можно отпустить (GDD §3.8.4).
      if (!(await realm.ownsLand(database, v.id))) {
        lines.push(ctx.t('realm.vassal_knight_line', { house: escapeHtml(label) }));
        kb.text(ctx.t('realm.btn_release', { house: label }), `rl:rel:${v.id}`).row();
        continue;
      }
      lines.push(ctx.t('realm.vassal_line', { house: escapeHtml(label), rate: v.tax_rate }));
      kb.text(ctx.t('realm.btn_tax', { house: label, rate: v.tax_rate }), `rl:tx:${v.id}`).row();
    }
    for (const inv of await realmService.pendingFor(database, house.id)) {
      const from = ['oath', 'alliance'].includes(inv.kind) ? inv.vassal_house_id : inv.liege_house_id;
      lines.push('', ctx.t(`realm.pending_${inv.kind}`, { house: escapeHtml(await realm.houseLabel(database, from, ctx.lang)) }));
      kb.text(ctx.t('realm.btn_accept'), `rl:y:${inv.id}`).text(ctx.t('realm.btn_decline'), `rl:n:${inv.id}`).row();
    }
    lines.push('', `<i>${ctx.t('realm.hint')}</i>`);
    if (allies.length) {
      const names = allies.map((a) => escapeHtml(a.name || ctx.t(realm.NAMELESS_KEY)));
      lines.splice(lines.length - 2, 0, '', ctx.t('realm.allies', { list: names.join(', ') }));
    }
    // Указ правителя (GDD §3.15.1): действующий — строкой, издать — «📜 Указ».
    if (!h.liege_house_id) {
      const d = await decreeService.activeDecree(database, house.id);
      lines.splice(lines.length - 2, 0, '', d ? ctx.t('decree.realm_line', { name: decreeName(ctx, d.kind) }) : ctx.t('decree.realm_none'));
      kb.text(ctx.t('decree.btn_open'), 'dc:o').row();
    }
    if (!h.liege_house_id) kb.text(ctx.t('realm.btn_country_name'), 'rl:rn').row();
    if (all.length) kb.text(ctx.t('rename.btn_lands'), 'rl:nl:0').row();
    if (await seats.buyoutOf(database, house.id)) kb.text(ctx.t('seat.btn_buyout'), 'rl:by:0').row();
    if (!h.liege_house_id) kb.text(ctx.t('realm.btn_oath'), 'rl:oath');
    kb.text(ctx.t('realm.btn_invite'), 'rl:inv').row()
      .text(ctx.t('war.btn_open'), 'wr:o').text(ctx.t('science.btn_open'), 'rl:sc').row();
    politicsRows(ctx, kb, allies.length)
      .text(ctx.t('common.back'), 'm:slime');
    return edit(ctx, lines.join('\n'), kb, opts);
  }

  async function fail(ctx, err) {
    if (!(err instanceof realmService.RealmError)) throw err;
    return ctx.answerCallbackQuery({ text: ctx.t(`realm.error_${err.code}`), show_alert: true });
  }

  registerPoliticsHandlers(bot, { database, edit, fail });

  // Наука страны (слой 9c): открытые знания, набранные очки, что можно изучать.
  bot.callbackQuery('rl:sc', async (ctx) => {
    await ctx.answerCallbackQuery();
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) return ctx.reply(ctx.t('start.need_start'));
    if (!(await realm.hasRealm(database, house.id))) return show(ctx);
    const known = await knowledgeService.knownOf(database, house.id);
    const progress = await knowledgeService.progressOf(database, house.id);
    const lines = [ctx.t('science.title'), '', ctx.t('science.known')];
    if (!known.length) lines.push(ctx.t('realm.none'));
    for (const k of known) {
      lines.push(ctx.t('science.known_line', {
        knowledge: ctx.t(`science.k_${k.knowledge}`), desc: ctx.t(`science.d_${k.knowledge}`),
        house: escapeHtml(await realm.houseLabel(database, k.opened_by_house_id, ctx.lang))
      }));
    }
    lines.push('', ctx.t('science.available'));
    const avail = await knowledgeService.available(database, house.id);
    if (!avail.length) lines.push(ctx.t('science.all_known'));
    for (const key of avail) {
      lines.push(ctx.t('science.avail_line', { knowledge: ctx.t(`science.k_${key}`), have: progress[key] || 0, need: SCIENCE.cost[KNOWLEDGE[key].tier] }));
    }
    lines.push('', `<i>${ctx.t('science.hint')}</i>`);
    return edit(ctx, lines.join('\n'), new InlineKeyboard().text(ctx.t('common.back'), 'rl:o'));
  });

  bot.callbackQuery('rl:o', async (ctx) => {
    await ctx.answerCallbackQuery();
    return show(ctx);
  });

  // Название страны — только правитель; ввод текстом (ожидание — в базе).
  const awaitingCountry = pendingInput(database, 'realm_title');
  bot.callbackQuery('rl:rn', async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    if ((await realm.getHouse(database, house.id)).liege_house_id) return ctx.answerCallbackQuery({ text: ctx.t('realm.country_only_ruler'), show_alert: true });
    if (!(await realm.hasRealm(database, house.id))) return ctx.answerCallbackQuery({ text: ctx.t('realm.error_no_realm'), show_alert: true });
    await ctx.answerCallbackQuery();
    await awaitingCountry.set(ctx.from.id, { houseId: house.id });
    return ctx.reply(ctx.t('realm.country_prompt', { min: SLIME_NAME.minLength, max: SLIME_NAME.maxLength }));
  });

  bot.on('message:text', async (ctx, next) => {
    const w = await awaitingCountry.get(ctx.from.id);
    if (!w || ctx.message.text.startsWith('/')) return next();
    const name = normalizeSlimeName(ctx.message.text);
    if (!name) return ctx.reply(ctx.t('realm.country_invalid', { min: SLIME_NAME.minLength, max: SLIME_NAME.maxLength }));
    if (!(await realm.hasRealm(database, w.houseId))) {
      await awaitingCountry.delete(ctx.from.id);
      return ctx.reply(ctx.t('realm.error_no_realm'));
    }
    if (!(await realm.setRealmName(database, w.houseId, name))) {
      return ctx.reply(ctx.t('realm.country_taken', { name: escapeHtml(name) }), { parse_mode: 'HTML' });
    }
    await awaitingCountry.delete(ctx.from.id);
    await worldFeed.onRealmNamed(database, w.houseId, name); // летопись: у страны имя (GDD §8.2.3)
    await ctx.reply(ctx.t('realm.country_named', { name: escapeHtml(name) }), { parse_mode: 'HTML' });
    return show(ctx, { reply: true });
  });

  // Названия владений по титулу (GDD §3.8.3, §4.2): список с ценами → имя текстом.
  async function showLands(ctx, page, opts) {
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) return ctx.reply(ctx.t('start.need_start'));
    const list = await renames.lands(database, house.id);
    if (!list.length) return show(ctx, opts);
    const pages = Math.ceil(list.length / LANDS_PAGE);
    const at = Math.min(page, pages - 1);
    const { have } = await renames.rules(database, house.id, 0);
    const kb = new InlineKeyboard();
    for (const u of list.slice(at * LANDS_PAGE, (at + 1) * LANDS_PAGE)) {
      kb.text(ctx.t('rename.btn_land', { title: ctx.t(`realm.title_${u.kind}`, { name: pick(ctx.lang, u.name_ru, u.name_en) }), n: u.price }), `rl:nm:${u.kind}:${u.id}`).row();
    }
    if (pages > 1) kb.text('◀️', `rl:nl:${(at + pages - 1) % pages}`).text(`${at + 1}/${pages}`, `rl:nl:${at}`).text('▶️', `rl:nl:${(at + 1) % pages}`).row();
    kb.text(ctx.t('common.back'), 'rl:o');
    return edit(ctx, ctx.t('rename.lands', { have }), kb, opts);
  }
  bot.callbackQuery(/^rl:nl:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    return showLands(ctx, Number(ctx.match[1]));
  });

  const awaitingLand = pendingInput(database, 'land_name');
  bot.callbackQuery(/^rl:nm:(barony|county|duchy|kingdom):(\d+)$/, async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    const [, kind, id] = ctx.match;
    let land;
    try {
      land = await renames.landOf(database, house.id, kind, Number(id));
    } catch (err) {
      if (!(err instanceof renames.RenameError)) throw err;
      return ctx.answerCallbackQuery({ text: ctx.t(`rename.error_${err.code}`), show_alert: true });
    }
    const r = await renames.rules(database, house.id, land.price);
    if (r.have < r.price) return ctx.answerCallbackQuery({ text: ctx.t('rename.error_no_money', { n: r.price }), show_alert: true });
    await ctx.answerCallbackQuery();
    await awaitingLand.set(ctx.from.id, { houseId: house.id, kind, id: Number(id) });
    return ctx.reply(`${ctx.t('rename.land_prompt', { ...r, name: pick(ctx.lang, land.name_ru, land.name_en) })}\n\n${priceLine(ctx, r)}`);
  });
  bot.on('message:text', async (ctx, next) => {
    const w = await awaitingLand.get(ctx.from.id);
    if (!w || ctx.message.text.startsWith('/')) return next();
    let done;
    try {
      done = await database.transaction((db) => renames.renameLand(db, w.houseId, w.kind, w.id, ctx.message.text));
    } catch (err) {
      return renameFailed(ctx, err, {}, awaitingLand);
    }
    await awaitingLand.delete(ctx.from.id);
    await ctx.reply(ctx.t('rename.land_named', { title: ctx.t(`realm.title_${done.kind}`, { name: escapeHtml(done.name) }) }) + paidLine(ctx, done.price), { parse_mode: 'HTML' });
    return showLands(ctx, 0, { reply: true });
  });

  // Выкуп ничьих земель держателем замка, цитадели, дворца (GDD §3.9.3a): список → вопрос → покупка.
  async function showBuyout(ctx, page) {
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) return ctx.reply(ctx.t('start.need_start'));
    const now = new Date();
    const b = await seats.buyoutOf(database, house.id, now);
    if (!b) return show(ctx);
    const lines = [ctx.t('seat.buyout_title'), '', ctx.t('seat.buyout_rules', { price: b.price, days: b.holdDays }), '', ctx.t('seat.buyout_have', { have: b.have })];
    lines.push(b.seat ? ctx.t(b.active ? 'seat.buyout_seat' : b.seat.status === 'active' ? 'seat.buyout_no_title' : 'seat.buyout_neglected', { kind: ctx.t(`building.${b.seat.kind}`) }) : ctx.t('seat.buyout_no_seat'));
    const kb = new InlineKeyboard();
    if (b.active) {
      if (b.nextAt) lines.push(ctx.t('seat.buyout_wait', { left: leftText(ctx.t, b.nextAt, now) }));
      lines.push('', b.lands.length ? ctx.t('seat.buyout_lands', { n: b.lands.length }) : ctx.t('seat.buyout_empty'));
      const pages = Math.max(1, Math.ceil(b.lands.length / LANDS_PAGE));
      const at = Math.min(page, pages - 1);
      for (const x of b.lands.slice(at * LANDS_PAGE, (at + 1) * LANDS_PAGE)) {
        const label = ctx.t('seat.land_line', { territory: pick(ctx.lang, x.name_ru, x.name_en), district: pick(ctx.lang, x.district_ru, x.district_en) });
        lines.push(`• ${escapeHtml(label)}`);
        if (!b.nextAt) kb.text(label, `rl:bq:${x.id}`).row();
      }
      if (pages > 1) kb.text('◀️', `rl:by:${(at + pages - 1) % pages}`).text(`${at + 1}/${pages}`, `rl:by:${at}`).text('▶️', `rl:by:${(at + 1) % pages}`).row();
    }
    kb.text(ctx.t('common.back'), 'rl:o');
    return edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery(/^rl:by:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    return showBuyout(ctx, Number(ctx.match[1]));
  });

  bot.callbackQuery(/^rl:bq:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) return ctx.reply(ctx.t('start.need_start'));
    const b = await seats.buyoutOf(database, house.id);
    const x = b?.lands.find((l) => Number(l.id) === Number(ctx.match[1]));
    if (!x || b.nextAt) return showBuyout(ctx, 0);
    const kb = new InlineKeyboard().text(ctx.t('seat.btn_buy', { n: b.price }), `rl:bk:${x.id}`).text(ctx.t('common.back'), 'rl:by:0');
    return edit(ctx, ctx.t('seat.buy_confirm', { territory: escapeHtml(pick(ctx.lang, x.name_ru, x.name_en)), n: b.price, have: b.have, days: b.holdDays }), kb);
  });

  bot.callbackQuery(/^rl:bk:(\d+)$/, async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    let done;
    try {
      done = await database.transaction((db) => seats.buyLand(db, house.id, Number(ctx.match[1]), new Date()));
    } catch (err) {
      if (!(err instanceof seats.SeatError)) throw err;
      return ctx.answerCallbackQuery({ text: ctx.t(`seat.error_${err.code}`, { n: err.details.n }), show_alert: true });
    }
    await ctx.answerCallbackQuery();
    return edit(ctx, ctx.t('seat.bought', { territory: escapeHtml(pick(ctx.lang, done.name.ru, done.name.en)), days: done.holdDays }), new InlineKeyboard().text(ctx.t('common.back'), 'rl:o'));
  });

  bot.callbackQuery(/^rl:(oath|inv|al)$/, async (ctx) => {
    const kind = { oath: 'oath', inv: 'invite', al: 'alliance' }[ctx.match[1]];
    if (kind !== 'oath') {
      const house = await players.getHouseByUser(database, ctx.from.id);
      if (!house) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
      if (!(await realm.hasRealm(database, house.id))) return ctx.answerCallbackQuery({ text: ctx.t('realm.error_no_realm'), show_alert: true });
      // Звать вассалов — только барон или выше (GDD §3.8.4): рыцарь и род без земли не зовут.
      if (kind === 'invite' && !(await realm.hasTitle(database, house.id))) return ctx.answerCallbackQuery({ text: ctx.t('realm.error_no_title'), show_alert: true });
    }
    await ctx.answerCallbackQuery();
    await awaiting.set(ctx.from.id, { kind, until: Date.now() + NAME_TTL_MS });
    await ctx.reply(ctx.t(`realm.prompt_${kind}`));
  });

  bot.on('message:text', async (ctx, nextHandler) => {
    const w = await awaiting.get(ctx.from.id);
    if (!w || w.until < Date.now() || ctx.message.text.startsWith('/')) return nextHandler();
    await awaiting.delete(ctx.from.id);
    const house = await players.getHouseByUser(database, ctx.from.id);
    try {
      await database.transaction(async (db) => {
        // Род ищем по имени рода (у рода без имени — по имени первого слайма, как его подпись).
        const target = await realm.houseByLabel(db, ctx.message.text);
        await realmService.propose(db, house.id, target, w.kind);
      });
    } catch (err) {
      if (!(err instanceof realmService.RealmError)) throw err;
      return ctx.reply(ctx.t(`realm.error_${err.code}`));
    }
    await ctx.reply(ctx.t('realm.proposed'));
    return show(ctx, { reply: true });
  });

  bot.callbackQuery(/^rl:(y|n):(\d+)$/, async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    try {
      await database.transaction((db) => realmService.respond(db, house.id, Number(ctx.match[2]), ctx.match[1] === 'y'));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t(ctx.match[1] === 'y' ? 'realm.accepted_short' : 'realm.declined_short'));
    return show(ctx);
  });

  // Рыцарь уходит из страны (GDD §3.8.4): вопрос — затем свободно, без войны.
  bot.callbackQuery('rl:leave', async (ctx) => {
    await ctx.answerCallbackQuery();
    const kb = new InlineKeyboard().text(ctx.t('realm.btn_leave_yes'), 'rl:leaveok').text(ctx.t('common.back'), 'rl:o');
    return edit(ctx, ctx.t('realm.leave_confirm'), kb);
  });
  bot.callbackQuery('rl:leaveok', async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    try {
      await database.transaction((db) => realmService.leave(db, house.id));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('realm.left'));
    return show(ctx);
  });

  // Господин отпускает рыцаря (GDD §3.8.4).
  bot.callbackQuery(/^rl:rel:(\d+)$/, async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    try {
      await database.transaction((db) => realmService.release(db, house.id, Number(ctx.match[1])));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('realm.released_short'));
    return show(ctx);
  });

  bot.callbackQuery(/^rl:tx:(\d+)$/, async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    const v = await realm.getHouse(database, Number(ctx.match[1]));
    try {
      // Ставки выше 20 % — только с «Налоговым правом» (слой 9c): круг по доступным.
      const max = (await knowledgeService.has(database, house.id, 'tax_law')) ? SCIENCE.effects.taxMax.tax_law : SCIENCE.effects.taxMax.base;
      const rates = TAX.rates.filter((r) => r <= max);
      await database.transaction((db) => realmService.setTax(db, house.id, Number(ctx.match[1]), next(rates, v?.tax_rate ?? 0)));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('notify.saved'));
    return show(ctx);
  });

}

module.exports = { registerRealmHandlers };
