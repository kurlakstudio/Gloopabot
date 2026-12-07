'use strict';

// Экран слайма (он же экран клетки) и перемещение — техдизайн слоя 1, §7.

const players = require('../repositories/players');
const world = require('../repositories/world');
const { ensurePlayer, normalizeSlimeName } = require('../services/playerService');
const { MovementError } = require('../services/movementService');
const { slimeScreenKeyboard, gotoKeyboard } = require('../keyboards/slime-keyboard');
const { remainingSteps } = require('../sim/movement');
const hex = require('../sim/hex');
const { escapeHtml } = require('../utils/html');
const { SLIME_NAME } = require('../constants/sim');
const needs = require('../sim/needs');
const { minutesToMs } = require('../sim/time');
const { FOOD } = require('../constants/needs');
const { RECIPES } = require('../constants/recipes');

const RENAME_TTL_MS = 5 * 60 * 1000;

function pick(lang, ru, en) {
  return lang === 'en' ? (en || ru) : (ru || en);
}

/** Строка состояния: здоровье, выносливость, усталость, слоты еды. */
function statusLine(ctx, slime, now = new Date()) {
  const max = needs.maxStats(slime.food_slots, now);
  const stamina = needs.currentStamina({ stamina: slime.stamina, staminaAt: slime.stamina_at, max: max.stamina, now });
  const hp = slime.state === 'dead' ? 0 : needs.currentHp({ hp: slime.hp, hpAt: slime.hp_at, max: max.hp, now });
  return ctx.t('slime.status', {
    hp: Math.round(hp), hpMax: Math.round(max.hp),
    stamina: Math.floor(stamina), staminaMax: Math.round(max.stamina),
    fatigue: Math.round(Number(slime.fatigue)),
    food: needs.activeSlots(slime.food_slots, now).length, foodMax: FOOD.slots
  });
}

/** Сколько реального времени осталось до конца таймерного занятия, «м:сс». */
function remainingText(activity, now = new Date()) {
  const end = new Date(activity.started_at).getTime() + minutesToMs(activity.minutes);
  const sec = Math.max(0, Math.round((end - now.getTime()) / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/** «м:сс» до момента iso. */
function untilText(iso, now = new Date()) {
  const sec = Math.max(0, Math.round((new Date(iso).getTime() - now.getTime()) / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/**
 * Строка пути: шаг стрелкой — направление; путь внутри своей территории — клетка цели;
 * в другую территорию — её имя. Плюс время до следующей клетки.
 */
async function movingLine(db, ctx, slime, cell) {
  const act = slime.activity;
  const next = act.next_at ? untilText(act.next_at) : '—';
  if (act.dir) return ctx.t('slime.moving_step', { dir: ctx.t(`dir.${act.dir}`), next });
  const targetCell = await world.getCellInfo(db, act.target.q, act.target.r);
  const steps = remainingSteps(act);
  if (targetCell?.territory_id === cell.territory_id) {
    return ctx.t('slime.moving_cell', { q: act.target.q, r: act.target.r, steps, next });
  }
  return ctx.t('slime.moving', {
    target: escapeHtml(pick(ctx.lang, targetCell?.territory_ru, targetCell?.territory_en)), steps, next
  });
}

/** Текст экрана слайма. */
async function buildSlimeScreen(db, ctx, slime) {
  const lang = ctx.lang;
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  const nearby = await players.listSlimesAtCell(db, slime.q, slime.r, slime.id);

  const lines = [
    ctx.t('slime.title', { name: escapeHtml(slime.name) }),
    ctx.t('slime.address', {
      region: escapeHtml(pick(lang, cell.region_ru, cell.region_en)),
      district: escapeHtml(pick(lang, cell.district_ru, cell.district_en)),
      territory: escapeHtml(pick(lang, cell.territory_ru, cell.territory_en))
    }),
    ctx.t('slime.terrain', { terrain: ctx.t(`terrain.${cell.terrain}`), q: slime.q, r: slime.r }),
    statusLine(ctx, slime)
  ];
  if (cell.is_starter_zone) lines.push(ctx.t('slime.starter_zone'));
  lines.push('');

  if (slime.activity?.type === 'move') {
    lines.push(await movingLine(db, ctx, slime, cell));
  } else if (slime.activity?.type === 'gather') {
    lines.push(ctx.t('slime.gathering', { resource: ctx.t(`item.${slime.activity.resource}`), left: remainingText(slime.activity) }));
  } else if (slime.activity?.type === 'craft') {
    const cooking = RECIPES[slime.activity.recipe]?.skill === 'cooking';
    lines.push(ctx.t(cooking ? 'slime.crafting' : 'slime.making', {
      item: ctx.t(`item.${slime.activity.recipe}`), left: remainingText(slime.activity)
    }));
  } else if (slime.activity?.type === 'sleep') {
    lines.push(ctx.t('slime.sleeping', { left: remainingText(slime.activity) }));
  } else if (slime.activity?.type === 'fight') {
    lines.push(ctx.t('slime.fighting', { monster: ctx.t(`monster.${slime.activity.monster}`) }));
  } else if (slime.activity?.type === 'dead') {
    lines.push(ctx.t('slime.dead', { left: untilText(slime.activity.revive_at) }));
  } else if (needs.isExhausted(slime.fatigue)) {
    lines.push(ctx.t('slime.exhausted'));
  } else {
    lines.push(ctx.t('slime.idle'));
  }

  lines.push('');
  if (nearby.length) {
    // Род без названия — просто имя слайма, без «(—)».
    const list = nearby.map((s) => (s.house_name
      ? ctx.t('slime.nearby_item', { name: escapeHtml(s.name), house: escapeHtml(s.house_name) })
      : escapeHtml(s.name))).join(', ');
    lines.push(ctx.t('slime.nearby', { list }));
  } else {
    lines.push(ctx.t('slime.nearby_none'));
  }
  return lines.join('\n');
}

function registerSlimeHandlers(bot, { database, movement, activity }) {
  const awaitingRename = new Map(); // userId → { slimeId, until }

  async function currentSlime(db, userId) {
    const user = await players.getUser(db, userId);
    if (!user || !user.selected_slime_id) return null;
    return players.getSlime(db, user.selected_slime_id);
  }

  async function showScreen(ctx, { edit = false, slime = null } = {}) {
    const s = slime || await currentSlime(database, ctx.from.id);
    if (!s) return ctx.reply(ctx.t('start.need_start'));
    const text = await buildSlimeScreen(database, ctx, s);
    const reply_markup = slimeScreenKeyboard(ctx.t, {
      busy: Boolean(s.activity) && !['fight', 'dead'].includes(s.activity.type),
      fighting: s.activity?.type === 'fight'
    });
    if (edit) {
      try {
        return await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup });
      } catch (err) {
        if (String(err.description || err.message).includes('message is not modified')) return undefined;
        throw err;
      }
    }
    return ctx.reply(text, { parse_mode: 'HTML', reply_markup });
  }

  function requireDb(ctx) {
    if (database.isEnabled()) return true;
    ctx.reply(ctx.t('common.not_ready'));
    return false;
  }

  bot.command('start', async (ctx) => {
    if (!requireDb(ctx)) return;
    const { slime, created } = await ensurePlayer(database, {
      userId: ctx.from.id,
      username: ctx.from.username,
      firstName: ctx.from.first_name,
      language: ctx.lang
    });
    if (created) {
      await ctx.reply(ctx.t('start.welcome_new', { name: escapeHtml(slime.name) }), { parse_mode: 'HTML' });
      awaitingRename.set(ctx.from.id, { slimeId: slime.id, until: Date.now() + RENAME_TTL_MS });
      await ctx.reply(ctx.t('slime.rename_prompt', { min: SLIME_NAME.minLength, max: SLIME_NAME.maxLength }));
      return;
    }
    await showScreen(ctx, { slime });
  });

  bot.command('slime', async (ctx) => {
    if (!requireDb(ctx)) return;
    await showScreen(ctx);
  });

  bot.callbackQuery('s:refresh', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showScreen(ctx, { edit: true });
  });

  // Из уведомления («дошёл до…»): новый экран слайма отдельным сообщением.
  bot.callbackQuery('s:open', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showScreen(ctx);
  });

  bot.callbackQuery(/^s:mv:(e|ne|nw|w|sw|se)$/, async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery();
    try {
      await movement.startStep(slime.id, ctx.match[1], { q: slime.q, r: slime.r });
      await ctx.answerCallbackQuery(ctx.t('move.started'));
    } catch (err) {
      if (!(err instanceof MovementError)) throw err;
      await ctx.answerCallbackQuery({ text: ctx.t(`move.error_${err.code}`), show_alert: true });
      return;
    }
    await showScreen(ctx, { edit: true });
  });

  bot.callbackQuery('s:stop', async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    if (slime?.activity?.type === 'move') await movement.stop(slime.id);
    else if (slime?.activity && activity) await activity.stop(slime.id);
    await ctx.answerCallbackQuery(ctx.t('move.stopped'));
    await showScreen(ctx, { edit: true });
  });

  bot.callbackQuery('s:goto', async (ctx) => {
    await ctx.answerCallbackQuery();
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return;
    const cell = await world.getCellInfo(database, slime.q, slime.r);
    const territories = await world.listTerritoriesOfDistrict(database, cell.district_id);
    await ctx.editMessageText(ctx.t('slime.goto_title'), {
      reply_markup: gotoKeyboard(ctx.t, territories, ctx.lang)
    });
  });

  bot.callbackQuery(/^s:goto:(start|t:\d+)$/, async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery();
    const target = ctx.match[1] === 'start'
      ? await world.getSpawnCell(database)
      : await world.getTerritoryCenterCell(database, Number(ctx.match[1].slice(2)));
    if (!target) return ctx.answerCallbackQuery({ text: ctx.t('move.error_no_path'), show_alert: true });
    if (hex.distance(target, slime) === 0) {
      await ctx.answerCallbackQuery(ctx.t('move.already_here'));
      return showScreen(ctx, { edit: true });
    }
    try {
      await movement.startMove(slime.id, { q: target.q, r: target.r });
      await ctx.answerCallbackQuery(ctx.t('move.started'));
    } catch (err) {
      if (!(err instanceof MovementError)) throw err;
      await ctx.answerCallbackQuery({ text: ctx.t(`move.error_${err.code}`), show_alert: true });
    }
    await showScreen(ctx, { edit: true });
  });

  bot.callbackQuery('s:rename', async (ctx) => {
    await ctx.answerCallbackQuery();
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return;
    awaitingRename.set(ctx.from.id, { slimeId: slime.id, until: Date.now() + RENAME_TTL_MS });
    await ctx.reply(ctx.t('slime.rename_prompt', { min: SLIME_NAME.minLength, max: SLIME_NAME.maxLength }));
  });

  bot.on('message:text', async (ctx, next) => {
    const pending = awaitingRename.get(ctx.from.id);
    if (!pending || pending.until < Date.now() || ctx.message.text.startsWith('/')) return next();
    const name = normalizeSlimeName(ctx.message.text);
    if (!name) {
      await ctx.reply(ctx.t('slime.rename_invalid', { min: SLIME_NAME.minLength, max: SLIME_NAME.maxLength }));
      return undefined;
    }
    if (!(await players.renameSlime(database, pending.slimeId, name))) {
      await ctx.reply(ctx.t('slime.rename_taken', { name: escapeHtml(name) }), { parse_mode: 'HTML' });
      return undefined;
    }
    awaitingRename.delete(ctx.from.id);
    await ctx.reply(ctx.t('slime.renamed', { name: escapeHtml(name) }), { parse_mode: 'HTML' });
    return showScreen(ctx);
  });

  return { showScreen, currentSlime };
}

module.exports = { registerSlimeHandlers, buildSlimeScreen, remainingText };
