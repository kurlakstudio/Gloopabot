'use strict';

// Экраны подслоя 2a: действия (добыча, сон), инвентарь и еда, готовка, навыки.

const { InlineKeyboard } = require('grammy');
const items = require('../repositories/items');
const world = require('../repositories/world');
const gathering = require('../sim/gathering');
const crafting = require('../sim/crafting');
const skillsSim = require('../sim/skills');
const { ActivityError } = require('../services/activityService');
const { GATHERABLES } = require('../constants/gathering');
const { RECIPES, INVENTORY } = require('../constants/recipes');
const { FOODS } = require('../constants/items');
const { MASTERY_SUCCESSES } = require('../constants/skills');
const { escapeHtml } = require('../utils/html');

function fmt1(n) {
  return Math.round(n * 10) / 10;
}

function registerLifeHandlers(bot, { database, activity, showScreen, currentSlime }) {
  async function withSlime(ctx, fn) {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    return fn(slime);
  }

  async function run(ctx, action, okKey) {
    try {
      await action();
      await ctx.answerCallbackQuery(ctx.t(okKey));
    } catch (err) {
      if (!(err instanceof ActivityError)) throw err;
      await ctx.answerCallbackQuery({ text: ctx.t(`activity.error_${err.code}`), show_alert: true });
      return false;
    }
    return true;
  }

  async function edit(ctx, text, kb) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  // «Действия»: что можно делать на этой клетке.
  bot.callbackQuery('a:menu', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const cell = await world.getCellInfo(database, slime.q, slime.r);
    const kb = new InlineKeyboard();
    for (const res of gathering.gatherablesAt(cell.terrain)) {
      kb.text(ctx.t('action.gather', { resource: ctx.t(`item.${res}`), minutes: GATHERABLES[res].minutes }), `a:g:${res}`).row();
    }
    kb.text(ctx.t('action.sleep'), 'a:sleep').row().text(ctx.t('common.back'), 's:refresh');
    const text = gathering.gatherablesAt(cell.terrain).length
      ? ctx.t('action.menu_title', { terrain: ctx.t(`terrain.${cell.terrain}`) })
      : ctx.t('action.menu_nothing', { terrain: ctx.t(`terrain.${cell.terrain}`) });
    await edit(ctx, text, kb);
  }));

  // Добыть ресурс: из меню действий (a:g — правим экран) или «Ещё раз» из уведомления
  // (a:ga — уведомление оставляем, экран присылаем новым сообщением).
  bot.callbackQuery(/^a:(g|ga):([a-z_]+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const ok = await run(ctx, () => activity.startGather(slime.id, ctx.match[2]), 'action.started');
    if (ok) await showScreen(ctx, { edit: ctx.match[1] === 'g' });
  }));

  bot.callbackQuery('a:sleep', (ctx) => withSlime(ctx, async (slime) => {
    const ok = await run(ctx, () => activity.startSleep(slime.id), 'action.sleep_started');
    if (ok) await showScreen(ctx, { edit: true });
  }));

  // Инвентарь: вес, ячейки, предметы; съесть еду.
  async function showInventory(ctx, slime) {
    const inv = await items.listInventory(database, slime.id);
    const load = gathering.inventoryLoad(inv);
    const lines = [ctx.t('inventory.title', {
      weight: fmt1(load.weight), weightMax: INVENTORY.baseWeightKg, slots: load.slots, slotsMax: INVENTORY.baseSlots
    })];
    const kb = new InlineKeyboard();
    if (!inv.length) lines.push(ctx.t('inventory.empty'));
    for (const it of inv) {
      const maker = it.maker_name ? ctx.t('inventory.maker', { maker: escapeHtml(it.maker_name) }) : '';
      lines.push(ctx.t('inventory.item', {
        item: ctx.t(`item.${it.type_key}`), quantity: it.quantity, quality: ctx.t(`quality.${it.quality}`), maker
      }));
      if (FOODS[it.type_key]) kb.text(ctx.t('inventory.eat', { item: ctx.t(`item.${it.type_key}`) }), `a:eat:${it.id}`).row();
    }
    kb.text(ctx.t('common.back'), 's:refresh');
    await edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery('a:inv', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    await showInventory(ctx, slime);
  }));

  bot.callbackQuery(/^a:eat:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const ok = await run(ctx, () => activity.eat(slime.id, ctx.match[1]), 'inventory.eaten');
    if (ok) await showInventory(ctx, await currentSlime(database, ctx.from.id));
  }));

  // Готовка: рецепты и чего не хватает.
  bot.callbackQuery('a:cook', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const counts = await items.countByType(database, slime.id);
    const lines = [ctx.t('cook.title')];
    const kb = new InlineKeyboard();
    for (const key of Object.keys(RECIPES)) {
      const r = RECIPES[key];
      const inputs = Object.entries(r.inputs).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', ');
      const missing = crafting.missingInputs(key, counts);
      lines.push(ctx.t(missing.length ? 'cook.recipe_missing' : 'cook.recipe_ready', {
        item: ctx.t(`item.${key}`), inputs, minutes: r.minutes
      }));
      if (!missing.length) kb.text(ctx.t('cook.make', { item: ctx.t(`item.${key}`) }), `a:c:${key}`).row();
    }
    kb.text(ctx.t('common.back'), 's:refresh');
    await edit(ctx, lines.join('\n'), kb);
  }));

  bot.callbackQuery(/^a:c:([a-z_]+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const ok = await run(ctx, () => activity.startCraft(slime.id, ctx.match[1]), 'action.started');
    if (ok) await showScreen(ctx, { edit: true });
  }));

  // Навыки: практика, веха, освоение.
  bot.callbackQuery('a:skills', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const list = await items.listSkills(database, slime.id);
    const lines = [ctx.t('skills.title')];
    if (!list.length) lines.push(ctx.t('skills.empty'));
    for (const s of list) {
      lines.push(ctx.t('skills.item', {
        skill: ctx.t(`skill.${s.skill}`),
        practice: fmt1(s.practice),
        cap: skillsSim.practiceCap(0),
        mastery: s.mastered_at
          ? ctx.t('skills.mastered')
          : ctx.t('skills.mastery_progress', { n: s.manual_successes, max: MASTERY_SUCCESSES })
      }));
    }
    await edit(ctx, lines.join('\n'), new InlineKeyboard().text(ctx.t('common.back'), 's:refresh'));
  }));
}

module.exports = { registerLifeHandlers };
