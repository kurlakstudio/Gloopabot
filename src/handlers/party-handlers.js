'use strict';

// Отряд (GDD §3.12.4; техдизайн слоя 9, §3).
//
// Callback-данные: pt:o — отряд выбранного слайма; pt:i — позвать (имя слайма текстом);
//   pt:y:<id> / pt:n:<id> — принять / отклонить приглашение; pt:g — охранник да/нет;
//   pt:l — выйти (командир — распустить); p:pa — напасть отрядом.

const { InlineKeyboard } = require('grammy');
const { pendingInput } = require('../services/pendingInput');
const players = require('../repositories/players');
const party = require('../services/partyService');
const { escapeHtml } = require('../utils/html');
const { PARTY } = require('../constants/war');

const NAME_TTL_MS = 5 * 60 * 1000;

const { peaceAt } = require('../services/realmPeace');

function registerPartyHandlers(bot, { database, pvp, currentSlime }) {
  const awaiting = pendingInput(database, 'party_name');

  async function edit(ctx, text, keyboard, { reply = false } = {}) {
    if (reply) return ctx.reply(text, { parse_mode: 'HTML', reply_markup: keyboard });
    try {
      return await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
      return undefined;
    }
  }

  async function fail(ctx, err) {
    if (!(err instanceof party.PartyError)) throw err;
    return ctx.answerCallbackQuery({ text: ctx.t(`party.error_${err.code}`, { max: PARTY.maxSize }), show_alert: true });
  }

  async function show(ctx, opts) {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.reply(ctx.t('start.need_start'));
    const house = await players.getHouseByUser(database, ctx.from.id);
    const m = await party.membershipOf(database, slime.id);
    const lines = [ctx.t('party.title', { name: escapeHtml(slime.name), max: PARTY.maxSize }), ''];
    const kb = new InlineKeyboard();
    if (!m) lines.push(ctx.t('party.none'));
    else {
      const p = await party.getParty(database, m.party_id);
      for (const x of await party.membersOf(database, m.party_id)) {
        lines.push(`${x.slime_id === p.leader_slime_id ? '⭐' : '•'} ${escapeHtml(x.name)}${x.guard ? ' 🛡' : ''}`);
      }
      kb.text(ctx.t(m.guard ? 'party.btn_guard_off' : 'party.btn_guard_on'), 'pt:g').text(ctx.t('party.btn_leave'), 'pt:l').row();
    }
    for (const inv of await party.pendingForHouse(database, house.id)) {
      lines.push('', ctx.t('party.pending', { name: escapeHtml(inv.slime_name), leader: escapeHtml(inv.leader_name) }));
      kb.text(ctx.t('realm.btn_accept'), `pt:y:${inv.id}`).text(ctx.t('realm.btn_decline'), `pt:n:${inv.id}`).row();
    }
    lines.push('', `<i>${ctx.t('party.hint')}</i>`);
    kb.text(ctx.t('party.btn_invite'), 'pt:i').row().text(ctx.t('common.back'), 'm:slime');
    return edit(ctx, lines.join('\n'), kb, opts);
  }

  bot.callbackQuery('pt:o', async (ctx) => {
    await ctx.answerCallbackQuery();
    return show(ctx);
  });

  bot.callbackQuery('pt:i', async (ctx) => {
    await ctx.answerCallbackQuery();
    await awaiting.set(ctx.from.id, Date.now() + NAME_TTL_MS);
    await ctx.reply(ctx.t('party.prompt'));
  });

  bot.on('message:text', async (ctx, next) => {
    const until = await awaiting.get(ctx.from.id);
    if (!until || until < Date.now() || ctx.message.text.startsWith('/')) return next();
    await awaiting.delete(ctx.from.id);
    const slime = await currentSlime(database, ctx.from.id);
    const { rows: [target] } = await database.query('SELECT id FROM slimes WHERE lower(name) = lower($1)', [ctx.message.text.trim()]);
    try {
      if (!target) throw new party.PartyError('not_found');
      await database.transaction((db) => party.invite(db, slime, target.id));
    } catch (err) {
      if (!(err instanceof party.PartyError)) throw err;
      return ctx.reply(ctx.t(`party.error_${err.code}`, { max: PARTY.maxSize }));
    }
    await ctx.reply(ctx.t('party.invited_sent'));
    return show(ctx, { reply: true });
  });

  bot.callbackQuery(/^pt:(y|n):(\d+)$/, async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    try {
      await database.transaction((db) => party.respond(db, house.id, Number(ctx.match[2]), ctx.match[1] === 'y'));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery();
    return show(ctx);
  });

  bot.callbackQuery(/^pt:(g|l)$/, async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    try {
      await database.transaction((db) => (ctx.match[1] === 'g' ? party.toggleGuard(db, slime) : party.leave(db, slime)));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('notify.saved'));
    return show(ctx);
  });

  // Напасть отрядом: каждый свободный участник на клетке — на своего противника.
  bot.callbackQuery('p:pa', async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    const m = slime && await party.membershipOf(database, slime.id);
    if (!m) return ctx.answerCallbackQuery({ text: ctx.t('party.error_no_party'), show_alert: true });
    const members = (await party.membersOf(database, m.party_id)).filter((x) => x.q === slime.q && x.r === slime.r && x.state !== 'dead' && (!x.activity || x.activity.type === 'move'));
    const houses = new Set(members.map((x) => x.house_id));
    const enemies = (await players.listSlimesAtCell(database, slime.q, slime.r, slime.id))
      .filter((s) => !houses.has(s.house_id) && !['fight', 'pvp'].includes(s.activity?.type));
    const peace = await peaceAt(database, slime);
    const targets = [];
    for (const e of enemies) if (!(await peace(e.house_id))) targets.push(e); // своя страна на её земле — не цель
    let started = 0;
    for (let i = 0; i < Math.min(members.length, targets.length); i++) {
      try {
        await pvp.attack(members[i].slime_id, targets[i].id);
        started++;
      } catch (err) {
        if (!err.code) throw err;
      }
    }
    return ctx.answerCallbackQuery({ text: ctx.t('party.attacked', { n: started }), show_alert: !started });
  });
}

module.exports = { registerPartyHandlers };
