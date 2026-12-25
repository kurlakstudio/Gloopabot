'use strict';

// Указы правителя (GDD §3.15): экран «📜 Указ» из «👑 Страны», выбор места сбора, «🙉 Вне указов».
//
// Callback-данные: dc:o — экран указа; dc:v:<kind> — описание указа до издания (все четыре вида);
//   dc:k:<kind> — издать (build | food | materials | boss);
//   dc:r — выбрать место сбора; dc:rm:<manorId> / dc:rw:<waypointId> — «📍 Сбор» в усадьбу / к метке;
//   dc:x — отменить указ; dc:ex — «🙉 Вне указов» у выбранного слайма (экран 🟢 Слайм).

const { InlineKeyboard } = require('grammy');
const players = require('../repositories/players');
const decreeService = require('../services/decreeService');
const coords = require('../sim/coords');
const { escapeHtml } = require('../utils/html');
const { pick, untilText } = require('./screens');
const { decreeName, decreeAbout, decreeProgress, decreeWho } = require('./decree-view');
const { DECREES } = require('../constants/decrees');
const treasury = require('../repositories/treasury');

function registerDecreeHandlers(bot, { database, showSection, currentSlime }) {
  async function edit(ctx, text, keyboard) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  async function rulerHouse(ctx) {
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) {
      await ctx.answerCallbackQuery(ctx.t('start.need_start'));
      return null;
    }
    if (!(await decreeService.isRuler(database, house.id))) {
      await ctx.answerCallbackQuery({ text: ctx.t('decree.error_not_ruler'), show_alert: true });
      return null;
    }
    return house;
  }

  /** «Издать — 10, поддерживать — 5 в сутки; в казне — N» (GDD §3.15.1). */
  const costLine = async (ctx, house) => ctx.t('decree.cost', {
    issue: DECREES.cost.issue, upkeep: DECREES.cost.upkeep, coin: ctx.t(`item.${DECREES.cost.coin}`), have: await treasury.count(database, house.id, DECREES.cost.coin)
  });

  async function show(ctx, house) {
    const now = new Date();
    const d = await decreeService.activeDecree(database, house.id);
    const lines = [ctx.t('decree.title'), ''];
    if (d) {
      lines.push(ctx.t(d.kind === 'rally' && d.point ? 'decree.current_rally' : 'decree.current', { name: decreeName(ctx, d.kind), ...(d.point ? coords.params(d.point) : {}) }));
      // Насколько род близок к цели; полное описание — по кнопке указа (GDD §3.15.4).
      const progress = decreeProgress(ctx, await decreeService.progressFor(database, house.id, d.kind));
      if (progress) lines.push(progress);
      if (d.paidUntil) lines.push(ctx.t('decree.paid_until', { left: untilText(d.paidUntil, now), n: DECREES.cost.upkeep }));
    } else lines.push(ctx.t('decree.none'));
    const wait = await decreeService.nextIssueAt(database, house.id, now);
    if (wait) lines.push(ctx.t('decree.cooldown', { left: untilText(wait, now) }));
    lines.push('', await costLine(ctx, house), '', `<i>${ctx.t('decree.hint', { cells: DECREES.maxCells })}</i>`);
    const kb = new InlineKeyboard();
    for (const kind of DECREES.kinds) {
      const mark = d?.kind === kind ? '✅ ' : '';
      kb.text(`${mark}${decreeName(ctx, kind)}`, `dc:v:${kind}`).row();
    }
    if (d) kb.text(ctx.t('decree.btn_cancel'), 'dc:x').row();
    kb.text(ctx.t('common.back'), 'rl:o');
    return edit(ctx, lines.join('\n'), kb);
  }

  // Описание указа до издания (GDD §3.15.4): что делают слаймы, алгоритм, запас к цели — и «Издать».
  async function view(ctx, house, kind) {
    const now = new Date();
    const d = await decreeService.activeDecree(database, house.id);
    const active = d?.kind === kind;
    const lines = [`📜 <b>${decreeName(ctx, kind)}</b>`];
    if (active) lines.push(ctx.t('decree.view_active'));
    lines.push('', decreeAbout(ctx, kind, await decreeService.progressFor(database, house.id, kind)));
    lines.push('', ...decreeWho(ctx, await decreeService.previewFor(database, house.id, kind, now), active), '', await costLine(ctx, house));
    const wait = active ? null : await decreeService.nextIssueAt(database, house.id, now);
    if (wait) lines.push('', ctx.t('decree.cooldown', { left: untilText(wait, now) }));
    const kb = new InlineKeyboard();
    // Сбор: место выбирают при издании; действующий сбор можно перенести в другое место.
    if (kind === 'rally') kb.text(ctx.t('decree.btn_rally_pick'), 'dc:r').row();
    else if (!active) kb.text(ctx.t('decree.btn_issue', { n: DECREES.cost.issue }), `dc:k:${kind}`).row();
    kb.text(ctx.t('common.back'), 'dc:o');
    return edit(ctx, lines.join('\n'), kb);
  }

  async function issue(ctx, house, kind, point = null) {
    let joined = 0;
    try {
      joined = await database.transaction(async (db) => {
        await decreeService.issue(db, house.id, kind, { point });
        return decreeService.joinFree(db, house.id, kind); // свободные — сразу, не ждут часа простоя (GDD §3.15.2)
      });
    } catch (err) {
      if (!(err instanceof decreeService.DecreeError)) throw err;
      return ctx.answerCallbackQuery({ text: ctx.t(`decree.error_${err.code}`, { n: DECREES.cost.issue }), show_alert: true });
    }
    await ctx.answerCallbackQuery(ctx.t(joined ? 'decree.issued_joined' : 'decree.issued', { name: decreeName(ctx, kind), n: joined }));
    return show(ctx, house);
  }

  bot.callbackQuery('dc:o', async (ctx) => {
    const house = await rulerHouse(ctx);
    if (!house) return undefined;
    await ctx.answerCallbackQuery();
    return show(ctx, house);
  });

  bot.callbackQuery(/^dc:v:(build|food|materials|boss|rally)$/, async (ctx) => {
    const house = await rulerHouse(ctx);
    if (!house) return undefined;
    await ctx.answerCallbackQuery();
    return view(ctx, house, ctx.match[1]);
  });

  bot.callbackQuery(/^dc:k:(build|food|materials|boss)$/, async (ctx) => {
    const house = await rulerHouse(ctx);
    return house ? issue(ctx, house, ctx.match[1]) : undefined;
  });

  // Место сбора (GDD §3.15.3): своя усадьба или метка рода.
  bot.callbackQuery('dc:r', async (ctx) => {
    const house = await rulerHouse(ctx);
    if (!house) return undefined;
    const { manors, waypoints } = await decreeService.rallyPoints(database, house.id);
    await ctx.answerCallbackQuery();
    const kb = new InlineKeyboard();
    for (const m of manors) {
      kb.text(ctx.t('decree.btn_point_manor', { territory: pick(ctx.lang, m.name_ru, m.name_en) || '—', ...coords.params(m) }), `dc:rm:${m.id}`).row();
    }
    for (const w of waypoints) {
      kb.text(ctx.t('decree.btn_point_waypoint', { name: w.name || pick(ctx.lang, w.name_ru, w.name_en) || '—', ...coords.params(w) }), `dc:rw:${w.id}`).row();
    }
    kb.text(ctx.t('common.back'), 'dc:v:rally');
    const text = manors.length || waypoints.length ? ctx.t('decree.rally_pick') : ctx.t('decree.rally_none');
    return edit(ctx, escapeHtml(text), kb);
  });

  bot.callbackQuery(/^dc:r(m|w):(\d+)$/, async (ctx) => {
    const house = await rulerHouse(ctx);
    if (!house) return undefined;
    const { manors, waypoints } = await decreeService.rallyPoints(database, house.id);
    const id = Number(ctx.match[2]);
    const p = (ctx.match[1] === 'm' ? manors : waypoints).find((x) => Number(x.id) === id);
    if (!p) return ctx.answerCallbackQuery({ text: ctx.t('decree.error_no_point'), show_alert: true });
    return issue(ctx, house, 'rally', { q: Number(p.q), r: Number(p.r) });
  });

  bot.callbackQuery('dc:x', async (ctx) => {
    const house = await rulerHouse(ctx);
    if (!house) return undefined;
    await decreeService.cancel(database, house.id);
    await ctx.answerCallbackQuery(ctx.t('decree.cancelled'));
    return show(ctx, house);
  });

  // «🙉 Вне указов» (GDD §3.15.2) — у выбранного слайма.
  bot.callbackQuery('dc:ex', async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    const on = await decreeService.toggleExempt(database, slime.id);
    await ctx.answerCallbackQuery(ctx.t(on ? 'decree.exempt_on' : 'decree.exempt_off', { name: slime.name }));
    return showSection(ctx, 'slime', { edit: true });
  });
}

module.exports = { registerDecreeHandlers };
