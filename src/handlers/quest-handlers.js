'use strict';

// Квесты и доска объявлений (GDD §6.5; техдизайн слоя 8, §3). Всё — стоя у доски.
//
// Callback-данные: qb:o — доска на клетке; qb:t:<id> — взять; qb:h:<id> — сдать; qb:x:<id> —
//   снять своё объявление; qb:pk — забрать из ящика; qb:my — мои квесты (с прогрессом);
//   qb:fc / qb:fa — металл и сумма сбора (владелец); мастер объявления:
//   qb:w:<шаблон>:<цель>:<n>:<качество>:<металл#>:<награда>:<дни>:<повторы> — недостающие части «-».

const { InlineKeyboard } = require('grammy');
const questService = require('../services/questService');
const { leftText } = require('./afk-view');
const { questTitle, ICON } = require('./quest-view');
const { escapeHtml } = require('../utils/html');
const { QUESTS, MARKET } = require('../constants/buildings');

const SHOWN = 10;
const next = (list, cur) => list[(list.indexOf(cur) + 1) % list.length];

function questLine(t, q, now) {
  return t('quest.line', {
    id: q.id, title: questTitle(t, q), reward: q.reward_amount, coin: t(`item.${q.reward_coin}`),
    repeats: q.repeat_left, left: leftText(t, q.deadline, now)
  });
}

function registerQuestHandlers(bot, { database, currentSlime }) {
  async function edit(ctx, text, keyboard) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  async function fail(ctx, err) {
    if (!(err instanceof questService.QuestError)) throw err;
    const d = err.details || {};
    return ctx.answerCallbackQuery({
      text: ctx.t(`quest.error_${err.code}`, {
        max: d.max, done: d.done, n: d.n, amount: d.amount, coin: d.coin ? ctx.t(`item.${d.coin}`) : undefined,
        fee: d.fee, feeCoin: d.feeCoin ? ctx.t(`item.${d.feeCoin}`) : undefined
      }),
      show_alert: true
    });
  }

  async function withBoard(ctx, fn) {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    let here;
    try {
      here = await questService.boardHere(database, slime);
    } catch (err) {
      return fail(ctx, err);
    }
    return fn(slime, here.building);
  }

  async function act(ctx, fn, okKey, okParams = () => ({})) {
    let res;
    try {
      res = await database.transaction(fn);
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t(okKey, okParams(res)));
    return true;
  }

  // ── Доска ───────────────────────────────────────────────────────────────────
  async function showBoard(ctx, slime, board) {
    const now = new Date();
    const open = await questService.openQuests(database, board.id, now);
    const mine = await questService.takenBy(database, slime.id);
    const posted = await questService.postedBy(database, slime.house_id, board.id);
    const box = await questService.boxOf(database, slime.house_id, board.id);
    const fee = questService.boardFee(board);
    const lines = [ctx.t('quest.board_title', { fee: fee.amount, coin: ctx.t(`item.${fee.coin}`) }), ''];
    const kb = new InlineKeyboard();
    const others = open.filter((q) => q.giver_house_id !== slime.house_id);
    lines.push(ctx.t('quest.open_title'));
    if (!others.length) lines.push(ctx.t('quest.none'));
    for (const q of others.slice(0, SHOWN)) {
      lines.push(questLine(ctx.t, q, now));
      kb.text(ctx.t('quest.btn_take', { id: q.id }), `qb:t:${q.id}`).row();
    }
    if (mine.length) {
      lines.push('', ctx.t('quest.mine_title'));
      for (const q of mine) {
        const done = await questService.progress(database, q);
        lines.push(questLine(ctx.t, q, now) + (done === null ? '' : ` · ${ctx.t('quest.progress', { done: Math.min(done, q.params.n), n: q.params.n })}`));
        if (q.board_id === board.id) kb.text(ctx.t('quest.btn_hand_in', { id: q.id }), `qb:h:${q.id}`).row();
      }
    }
    if (posted.length) {
      lines.push('', ctx.t('quest.posted_title'));
      for (const q of posted) {
        lines.push(`${questLine(ctx.t, q, now)} · ${ctx.t(`quest.status_${q.status}`)}`);
        if (q.status === 'open') kb.text(ctx.t('quest.btn_cancel', { id: q.id }), `qb:x:${q.id}`).row();
      }
    }
    if (box.length) {
      lines.push('', ctx.t('quest.box', { list: box.map((i) => `${ctx.t(`item.${i.type_key}`)} ×${i.quantity}`).join(', ') }));
      kb.text(ctx.t('quest.btn_pickup'), 'qb:pk').row();
    }
    kb.text(ctx.t('quest.btn_new'), 'qb:w:-:-:-:-:-:-:-:-').row();
    if (board.house_id === slime.house_id) {
      kb.text(ctx.t('quest.btn_fee_coin', { coin: ctx.t(`item.${fee.coin}`) }), 'qb:fc').text(ctx.t('quest.btn_fee', { n: fee.amount }), 'qb:fa').row();
    }
    kb.text(ctx.t('market.btn_refresh'), 'qb:o').text(ctx.t('common.back'), 'm:map');
    return edit(ctx, lines.join('\n'), kb);
  }

  const fresh = async (id) => (await database.query('SELECT * FROM buildings WHERE id = $1', [id])).rows[0];

  bot.callbackQuery('qb:o', (ctx) => withBoard(ctx, async (slime, board) => {
    await ctx.answerCallbackQuery();
    return showBoard(ctx, slime, board);
  }));

  bot.callbackQuery(/^qb:t:(\d+)$/, (ctx) => withBoard(ctx, async (slime, board) => {
    if (await act(ctx, (db) => questService.take(db, slime, Number(ctx.match[1]), new Date()), 'quest.taken')) return showBoard(ctx, slime, board);
    return undefined;
  }));

  bot.callbackQuery(/^qb:h:(\d+)$/, (ctx) => withBoard(ctx, async (slime, board) => {
    const ok = await act(ctx, (db) => questService.handIn(db, slime, Number(ctx.match[1]), new Date()), 'quest.handed_in',
      (r) => ({ reward: r.reward, coin: ctx.t(`item.${r.coin}`) }));
    if (ok) return showBoard(ctx, slime, board);
    return undefined;
  }));

  bot.callbackQuery(/^qb:he:(\d+)$/, async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    await act(ctx, (db) => questService.handIn(db, slime, Number(ctx.match[1]), new Date()), 'quest.handed_in',
      (r) => ({ reward: r.reward, coin: ctx.t(`item.${r.coin}`) }));
    return undefined;
  });

  bot.callbackQuery(/^qb:x:(\d+)$/, (ctx) => withBoard(ctx, async (slime, board) => {
    if (await act(ctx, (db) => questService.cancel(db, slime, Number(ctx.match[1])), 'quest.cancelled')) return showBoard(ctx, slime, board);
    return undefined;
  }));

  bot.callbackQuery('qb:pk', (ctx) => withBoard(ctx, async (slime, board) => {
    if (await act(ctx, (db) => questService.pickup(db, slime), 'quest.picked')) return showBoard(ctx, slime, board);
    return undefined;
  }));

  bot.callbackQuery(/^qb:(fc|fa)$/, (ctx) => withBoard(ctx, async (slime, board) => {
    const cur = questService.boardFee(board);
    const nextFee = ctx.match[1] === 'fc' ? { ...cur, coin: next(MARKET.coins, cur.coin) } : { ...cur, amount: next(QUESTS.fees, cur.amount) };
    if (await act(ctx, (db) => questService.setFee(db, slime, board.id, nextFee), 'notify.saved')) return showBoard(ctx, slime, await fresh(board.id));
    return undefined;
  }));

  // ── Мои квесты (где угодно) ──────────────────────────────────────────────────
  bot.callbackQuery('qb:my', async (ctx) => {
    await ctx.answerCallbackQuery();
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return undefined;
    const now = new Date();
    const mine = await questService.takenBy(database, slime.id);
    const lines = [ctx.t('quest.mine_title')];
    if (!mine.length) lines.push(ctx.t('quest.none'));
    for (const q of mine) {
      const done = await questService.progress(database, q);
      lines.push(questLine(ctx.t, q, now) + (done === null ? '' : ` · ${ctx.t('quest.progress', { done: Math.min(done, q.params.n), n: q.params.n })}`));
    }
    lines.push('', `<i>${ctx.t('quest.hand_in_hint')}</i>`);
    const kb = new InlineKeyboard();
    for (const q of mine.filter((x) => x.template === 'escort')) kb.text(ctx.t('quest.btn_hand_in', { id: q.id }), `qb:he:${q.id}`).row();
    return edit(ctx, lines.join('\n'), kb.text(ctx.t('common.back'), 'm:slime'));
  });

  // ── Мастер объявления ────────────────────────────────────────────────────────
  bot.callbackQuery(/^qb:w:(.+)$/, (ctx) => withBoard(ctx, async (slime, board) => {
    const parts = ctx.match[1].split(':');
    if (parts.length !== 8) return ctx.answerCallbackQuery();
    const [tpl, target, n, quality, coinIdx, amount, days, repeats] = parts;
    const data = (i, v) => `qb:w:${parts.map((x, j) => (j === i ? v : x)).join(':')}`;
    const kb = new InlineKeyboard();
    let title;
    if (tpl === '-') {
      title = ctx.t('quest.w_template');
      for (const t of QUESTS.templates) kb.text(`${ICON[t]} ${ctx.t(`quest.tpl_${t}`)}`, data(0, t)).row();
    } else if (target === '-' && tpl === 'bounty') {
      // Цель «Награды за голову» — преступники и те, кто нападал на твой род.
      const list = await questService.bountyTargets(database, slime.house_id, new Date());
      title = ctx.t(list.length ? 'quest.w_bounty' : 'quest.w_bounty_none');
      for (const s of list) kb.text(`🎯 ${s.name}`, `qb:w:bounty:${s.id}:1:0:-:-:-:1`).row();
    } else if (target === '-' && tpl === 'escort') {
      // Куда сопроводить: территории района доски.
      const { rows } = await database.query(
        'SELECT t.id, t.name_ru, t.name_en FROM territories t WHERE t.district_id = (SELECT district_id FROM territories WHERE id = $1) ORDER BY t.id',
        [board.territory_id]
      );
      title = ctx.t('quest.w_escort');
      for (const t of rows) kb.text(ctx.lang === 'en' ? t.name_en : t.name_ru, `qb:w:escort:${t.id}:1:0:-:-:-:1`).row();
    } else if (target === '-') {
      title = ctx.t('quest.w_target');
      questService.TARGETS[tpl].forEach((x, i) => {
        kb.text(tpl === 'hunt' ? ctx.t(`monster.${x}`) : ctx.t(`item.${x}`), data(1, x));
        if (i % 2 === 1) kb.row();
      });
      kb.row();
    } else if (n === '-') {
      title = ctx.t('quest.w_count');
      for (const c of QUESTS.counts) kb.text(`×${c}`, data(2, String(c)));
      kb.row();
    } else if (quality === '-' && tpl === 'craft') {
      title = ctx.t('quest.w_quality');
      for (const q of QUESTS.qualities) kb.text(ctx.t(`quality.${q}`), data(3, String(q))).row();
    } else if (coinIdx === '-') {
      title = ctx.t('quest.w_coin');
      MARKET.coins.forEach((c, i) => kb.text(ctx.t(`item.${c}`), `qb:w:${[tpl, target, n, quality === '-' ? '0' : quality, String(i), amount, days, repeats].join(':')}`).row());
    } else if (amount === '-') {
      title = ctx.t('quest.w_reward', { coin: ctx.t(`item.${MARKET.coins[Number(coinIdx)]}`) });
      for (const a of QUESTS.rewards) kb.text(String(a), data(5, String(a)));
      kb.row();
    } else if (days === '-') {
      title = ctx.t('quest.w_days');
      for (const d of QUESTS.days) kb.text(ctx.t('quest.days', { n: d }), data(6, String(d)));
      kb.row();
    } else if (repeats === '-') {
      title = ctx.t('quest.w_repeats', { fee: questService.boardFee(board).amount, coin: ctx.t(`item.${questService.boardFee(board).coin}`) });
      for (const r of QUESTS.repeats) kb.text(`×${r}`, data(7, String(r)));
      kb.row();
    } else {
      const params = tpl === 'bounty' ? { target: Number(target), n: 1 } : tpl === 'escort' ? { territory: Number(target), n: 1 }
        : tpl === 'hunt' ? { monster: target, n: Number(n) } : { item: target, n: Number(n), ...(tpl === 'craft' ? { quality: Number(quality) } : {}) };
      let res;
      try {
        res = await database.transaction((db) => questService.post(db, slime, {
          template: tpl, params, rewardCoin: MARKET.coins[Number(coinIdx)], rewardAmount: Number(amount),
          days: Number(days), repeats: Number(repeats), now: new Date()
        }));
      } catch (err) {
        return fail(ctx, err);
      }
      await ctx.answerCallbackQuery(ctx.t('quest.posted', { id: res.quest.id }));
      return showBoard(ctx, slime, board);
    }
    await ctx.answerCallbackQuery();
    kb.text(ctx.t('common.back'), 'qb:o');
    return edit(ctx, `${title}\n\n${escapeHtml(ctx.t('quest.w_hint'))}`, kb);
  }));
}

module.exports = { registerQuestHandlers };
