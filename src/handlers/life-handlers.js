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
const combatSim = require('../sim/combat');
const { CombatError } = require('../services/combatService');
const { renderFight } = require('./fight-view');
const { GEAR, SLOTS } = require('../constants/equipment');
const needs = require('../sim/needs');

function fmt1(n) {
  return Math.round(n * 10) / 10;
}

function registerLifeHandlers(bot, { database, activity, combat, showScreen, currentSlime }) {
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
    const monsters = combatSim.monstersAt({ terrain: cell.terrain, isStarterZone: cell.is_starter_zone, regionKey: cell.region_key });
    if (monsters.length && combat) {
      kb.text(ctx.t('action.hunt', { monsters: monsters.map((m) => ctx.t(`monster.${m}`)).join(', ') }), 'a:hunt').row();
    }
    kb.text(ctx.t('action.sleep'), 'a:sleep').row().text(ctx.t('common.back'), 's:refresh');
    const text = gathering.gatherablesAt(cell.terrain).length || monsters.length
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
      if (GEAR[it.type_key]) {
        lines.push(ctx.t('inventory.gear_item', {
          item: ctx.t(`item.${it.type_key}`), quality: ctx.t(`quality.${it.quality}`), maker,
          dur: Math.round(Number(it.durability)), durMax: GEAR[it.type_key].durability
        }));
        kb.text(ctx.t('inventory.equip', { item: ctx.t(`item.${it.type_key}`) }), `a:eq:${it.id}`).row();
        continue;
      }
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
    const known = Object.fromEntries((await items.listSkills(database, slime.id)).map((s) => [s.skill, s]));
    const lines = [ctx.t('cook.title')];
    const kb = new InlineKeyboard();
    // Рецепты сгруппированы по навыку ремесла: заголовок — навык, практика и освоение.
    const bySkill = {};
    for (const key of Object.keys(RECIPES)) (bySkill[RECIPES[key].skill] ||= []).push(key);
    for (const [skill, keys] of Object.entries(bySkill)) {
      const s = known[skill];
      lines.push('', ctx.t('cook.skill_header', {
        skill: ctx.t(`skill.${skill}`),
        practice: fmt1(s ? s.practice : 0),
        cap: skillsSim.practiceCap(0),
        mastery: s?.mastered_at
          ? ctx.t('skills.mastered')
          : ctx.t('skills.mastery_progress', { n: s ? s.manual_successes : 0, max: MASTERY_SUCCESSES })
      }));
      for (const key of keys) {
        const r = RECIPES[key];
        const inputs = Object.entries(r.inputs).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', ');
        const missing = crafting.missingInputs(key, counts);
        lines.push(ctx.t(missing.length ? 'cook.recipe_missing' : 'cook.recipe_ready', {
          item: ctx.t(`item.${key}`), inputs, minutes: r.minutes
        }));
        if (!missing.length) kb.text(ctx.t('cook.make', { item: ctx.t(`item.${key}`) }), `a:c:${key}`).row();
      }
    }
    lines.push('', ctx.t('cook.quality_hint'));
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

  // Снаряжение: два набора, снять предмет.
  async function showGear(ctx, slime) {
    const equipped = await items.listEquipped(database, slime.id);
    const bySlot = Object.fromEntries(equipped.map((i) => [i.equipped_slot, i]));
    const lines = [ctx.t('gear.title')];
    const kb = new InlineKeyboard();
    for (const set of ['combat', 'civil']) {
      lines.push('', ctx.t(`gear.set_${set}`));
      for (const slot of SLOTS[set]) {
        const it = bySlot[slot];
        if (!it) continue;
        lines.push(ctx.t('gear.slot_item', {
          slot: ctx.t(`slot.${slot}`), item: ctx.t(`item.${it.type_key}`),
          dur: Math.round(it.durability), durMax: GEAR[it.type_key].durability
        }));
        kb.text(ctx.t('gear.unequip', { item: ctx.t(`item.${it.type_key}`) }), `a:uq:${slot}`).row();
      }
      if (!SLOTS[set].some((slot) => bySlot[slot])) lines.push(ctx.t('gear.empty'));
    }
    kb.text(ctx.t('common.back'), 's:refresh');
    await edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery('a:gear', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    await showGear(ctx, slime);
  }));

  bot.callbackQuery(/^a:eq:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const inv = await items.listInventory(database, slime.id);
    const it = inv.find((i) => String(i.id) === ctx.match[1]);
    if (!it || !GEAR[it.type_key] || ['fight', 'dead'].includes(slime.activity?.type)) {
      return ctx.answerCallbackQuery({ text: ctx.t('gear.cannot'), show_alert: true });
    }
    await database.transaction((db) => items.equip(db, slime.id, it.id, GEAR[it.type_key].slot));
    await ctx.answerCallbackQuery(ctx.t('gear.equipped'));
    return showGear(ctx, slime);
  }));

  bot.callbackQuery(/^a:uq:([a-z]+)$/, (ctx) => withSlime(ctx, async (slime) => {
    if (['fight', 'dead'].includes(slime.activity?.type)) {
      return ctx.answerCallbackQuery({ text: ctx.t('gear.cannot'), show_alert: true });
    }
    await items.unequip(database, slime.id, ctx.match[1]);
    await ctx.answerCallbackQuery(ctx.t('gear.unequipped'));
    return showGear(ctx, slime);
  }));

  // Охота и бой.
  function fightView(ctx, slime, result) {
    return renderFight(ctx.t, { ...result, name: slime.name });
  }

  bot.callbackQuery('a:hunt', (ctx) => withSlime(ctx, async (slime) => {
    let started;
    try {
      started = await combat.startHunt(slime.id);
    } catch (err) {
      if (!(err instanceof CombatError)) throw err;
      return ctx.answerCallbackQuery({ text: ctx.t(`fight.error_${err.code}`), show_alert: true });
    }
    await ctx.answerCallbackQuery(ctx.t('fight.started'));
    const view = fightView(ctx, slime, {
      outcome: 'start', activity: started.activity, monster: started.activity.monster, hp: started.hp, hpMax: started.hpMax
    });
    return ctx.reply(view.text, { parse_mode: 'HTML', reply_markup: view.keyboard });
  }));

  bot.callbackQuery('f:view', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    if (slime.activity?.type !== 'fight') return showScreen(ctx);
    const now = new Date();
    const max = needs.maxStats(slime.food_slots, now);
    const hp = needs.currentHp({ hp: slime.hp, hpAt: slime.hp_at, max: max.hp, now });
    const view = fightView(ctx, slime, {
      outcome: 'continue', activity: slime.activity, monster: slime.activity.monster, round: slime.activity.last, hp, hpMax: max.hp
    });
    return ctx.reply(view.text, { parse_mode: 'HTML', reply_markup: view.keyboard });
  }));

  bot.callbackQuery(/^f:(melee|ranged|defense|flee)$/, (ctx) => withSlime(ctx, async (slime) => {
    let result;
    try {
      result = await combat.act(slime.id, ctx.match[1]);
    } catch (err) {
      if (!(err instanceof CombatError)) throw err;
      return ctx.answerCallbackQuery({ text: ctx.t(`fight.error_${err.code}`), show_alert: true });
    }
    await ctx.answerCallbackQuery();
    const view = fightView(ctx, slime, result);
    return edit(ctx, view.text, view.keyboard);
  }));
}

module.exports = { registerLifeHandlers };
