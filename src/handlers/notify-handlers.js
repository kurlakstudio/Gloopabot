'use strict';

// Уведомления и сводки из раздела 🟢 (GDD §8.1; техдизайн слоя 4, §5, §7).
//
// Callback-данные: n:open — экран настроек; n:digest — сводка сейчас;
//   n:new — настройки новым сообщением (кнопка в сводке);
//   n:f — выбор частоты, n:f:<0|1|2|4>; n:c:<category> — вкл/выкл категорию;
//   n:acc:<on|off|go> — режим для незрячих (go — из предложения при /start; и команда /access);
//   n:d — тихие часы вкл/выкл, n:ds:<±>, n:de:<±> — их начало/конец; n:tz:<±> — часовой пояс ±1 час.

const { InlineKeyboard } = require('grammy');
const players = require('../repositories/players');
const { setAccessible } = require('../middlewares/accessible');
const { mainKeyboard } = require('../keyboards/main-keyboard');
const digestSim = require('../sim/digest');
const { splitLongText } = require('../worker/sender');
const { DIGEST_HOURS, ALERT_CATEGORIES } = require('../constants/digest');

const TZ_LIMIT = { min: -12 * 60, max: 14 * 60 };

function tzText(offsetMin) {
  const sign = offsetMin < 0 ? '−' : '+';
  const abs = Math.abs(offsetMin);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/** Экран настроек уведомлений. */
function settingsScreen(ctx, user, now = new Date()) {
  const s = digestSim.normalizeSettings(user.notification_settings);
  const offset = digestSim.tzOffset(user);
  const mark = (on) => (on ? '✅' : '▫️');
  const lines = [
    ctx.t('notify.title', { time: digestSim.localTime(now, offset).text, tz: tzText(offset) }),
    '',
    ctx.t('notify.freq', { value: ctx.t(`notify.freq_${s.digestPerDay}`) }),
    s.dnd.enabled ? ctx.t('notify.dnd_on', { start: s.dnd.start, end: s.dnd.end }) : ctx.t('notify.dnd_off'),
    '',
    ctx.t('notify.cats'),
    ...ALERT_CATEGORIES.map((c) => `${mark(s.categories[c])} ${ctx.t(`notify.cat_${c}`)}`),
    '',
    ctx.t(user.accessible ? 'a11y.setting_on' : 'a11y.setting_off'),
    '',
    `<i>${ctx.t('notify.hint')}</i>`
  ];
  const kb = new InlineKeyboard().text(ctx.t('notify.btn_freq'), 'n:f').row();
  // Режим для незрячих (GDD §8.4).
  kb.text(ctx.t(user.accessible ? 'a11y.btn_disable' : 'a11y.btn_enable'), `n:acc:${user.accessible ? 'off' : 'on'}`).row();
  ALERT_CATEGORIES.forEach((c, i) => {
    kb.text(`${mark(s.categories[c])} ${ctx.t(`notify.cat_${c}`)}`, `n:c:${c}`);
    if (i % 2 === 1) kb.row();
  });
  kb.row().text(ctx.t(s.dnd.enabled ? 'notify.btn_dnd_off' : 'notify.btn_dnd_on'), 'n:d').row();
  if (s.dnd.enabled) {
    const back = ctx.accessible ? ctx.t('a11y.btn_earlier') : '◀';
    kb.text(back, 'n:ds:-').text(ctx.t('notify.btn_dnd_start', { hour: s.dnd.start }), 'n:ds:+').row()
      .text(back, 'n:de:-').text(ctx.t('notify.btn_dnd_end', { hour: s.dnd.end }), 'n:de:+').row();
  }
  kb.text(ctx.t('notify.btn_tz_minus'), 'n:tz:-').text(ctx.t('notify.btn_tz_plus'), 'n:tz:+').row()
    .text(ctx.t('common.back'), 'm:slime');
  return { text: lines.join('\n'), keyboard: kb };
}

function registerNotifyHandlers(bot, { database, digest }) {
  async function edit(ctx, { text, keyboard }) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  async function show(ctx) {
    const user = await players.getUser(database, ctx.from.id);
    if (!user) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    return edit(ctx, settingsScreen(ctx, user));
  }

  /** Изменить настройки (и расписание сводок), затем перерисовать экран. */
  async function change(ctx, fn) {
    const ok = await database.transaction(async (db) => {
      const user = await players.getUser(db, ctx.from.id);
      if (!user) return false;
      const settings = digestSim.normalizeSettings(user.notification_settings);
      const offset = digestSim.tzOffset(user);
      const next = fn(settings, offset);
      if (next.offset !== undefined && next.offset !== offset) {
        await players.setTimezoneOffset(db, ctx.from.id, next.offset);
      }
      await players.setNotificationSettings(db, ctx.from.id, next.settings || settings);
      await digest.reschedule(db, ctx.from.id);
      return true;
    });
    if (!ok) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    await ctx.answerCallbackQuery(ctx.t('notify.saved'));
    return show(ctx);
  }

  // Режим для незрячих: кнопка в настройках, предложение при /start и команда /access (GDD §8.4).
  async function toggleAccessible(ctx, on) {
    const user = await players.getUser(database, ctx.from.id);
    if (!user) return false;
    const next = on === null ? !user.accessible : on;
    await setAccessible(database, ctx.from.id, next);
    ctx.accessible = next;
    return next;
  }

  // n:acc:on|off — из настроек (экран перерисовывается); n:acc:go — из предложения при /start.
  bot.callbackQuery(/^n:acc:(on|off|go)$/, async (ctx) => {
    const on = await toggleAccessible(ctx, ctx.match[1] !== 'off');
    await ctx.answerCallbackQuery(ctx.t(on ? 'a11y.enabled' : 'a11y.disabled'));
    await ctx.reply(ctx.t(on ? 'a11y.enabled_long' : 'a11y.disabled'), { reply_markup: mainKeyboard(null, on ? (k) => ctx.t(`menu.${k}`) : null, ctx.menuSections) });
    if (ctx.match[1] === 'go') return undefined;
    return show(ctx);
  });

  bot.command('access', async (ctx) => {
    const on = await toggleAccessible(ctx, null);
    if (on === false && !(await players.getUser(database, ctx.from.id))) return ctx.reply(ctx.t('start.need_start'));
    return ctx.reply(ctx.t(on ? 'a11y.enabled_long' : 'a11y.disabled'), { reply_markup: mainKeyboard(null, on ? (k) => ctx.t(`menu.${k}`) : null, ctx.menuSections) });
  });

  bot.callbackQuery('n:open', async (ctx) => {
    await ctx.answerCallbackQuery();
    return show(ctx);
  });

  // Из сообщения-сводки — новым сообщением, чтобы сводку не затереть.
  bot.callbackQuery('n:new', async (ctx) => {
    await ctx.answerCallbackQuery();
    const user = await players.getUser(database, ctx.from.id);
    if (!user) return ctx.reply(ctx.t('start.need_start'));
    const screen = settingsScreen(ctx, user);
    return ctx.reply(screen.text, { parse_mode: 'HTML', reply_markup: screen.keyboard });
  });

  bot.callbackQuery('n:f', async (ctx) => {
    await ctx.answerCallbackQuery();
    const kb = new InlineKeyboard();
    for (const n of Object.keys(DIGEST_HOURS).map(Number).sort((a, b) => b - a)) {
      kb.text(ctx.t(`notify.freq_${n}`), `n:f:${n}`).row();
    }
    kb.text(ctx.t('common.back'), 'n:open');
    await edit(ctx, { text: ctx.t('notify.freq_title'), keyboard: kb });
  });

  bot.callbackQuery(/^n:f:(\d)$/, (ctx) => {
    const n = Number(ctx.match[1]);
    if (!DIGEST_HOURS[n]) return ctx.answerCallbackQuery();
    return change(ctx, (s) => ({ settings: { ...s, digestPerDay: n } }));
  });

  bot.callbackQuery(/^n:c:([a-z]+)$/, (ctx) => {
    const c = ctx.match[1];
    if (!ALERT_CATEGORIES.includes(c)) return ctx.answerCallbackQuery();
    return change(ctx, (s) => ({ settings: { ...s, categories: { ...s.categories, [c]: !s.categories[c] } } }));
  });

  bot.callbackQuery('n:d', (ctx) => change(ctx, (s) => ({ settings: { ...s, dnd: { ...s.dnd, enabled: !s.dnd.enabled } } })));

  bot.callbackQuery(/^n:d(s|e):([+-])$/, (ctx) => {
    const field = ctx.match[1] === 's' ? 'start' : 'end';
    const delta = ctx.match[2] === '+' ? 1 : -1;
    return change(ctx, (s) => ({ settings: { ...s, dnd: { ...s.dnd, [field]: (s.dnd[field] + delta + 24) % 24 } } }));
  });

  bot.callbackQuery(/^n:tz:([+-])$/, (ctx) => {
    const delta = ctx.match[1] === '+' ? 60 : -60;
    return change(ctx, (s, offset) => ({ offset: Math.min(TZ_LIMIT.max, Math.max(TZ_LIMIT.min, offset + delta)) }));
  });

  // Сводка по запросу: собирается сейчас, приходит отдельным сообщением; следующая плановая —
  // как обычно (период считается от этой).
  bot.callbackQuery('n:digest', async (ctx) => {
    await ctx.answerCallbackQuery();
    const text = await database.transaction((db) => digest.sendDigest(db, ctx.from.id, { enqueue: false }));
    // Длинная — несколькими сообщениями, как плановая (GDD §8.1.1; находка стенда 2026-12-12).
    for (const part of text ? splitLongText(text) : [ctx.t('notify.nothing')]) await ctx.reply(part, { parse_mode: 'HTML' });
  });
}

module.exports = { registerNotifyHandlers, settingsScreen, tzText };
