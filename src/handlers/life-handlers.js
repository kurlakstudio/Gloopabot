'use strict';

// Действия разделов «Дела» и «Вещи»: добыча, охота и бой, сон, ремесло, еда, снаряжение, навыки.
// Сами экраны разделов — screens.js.

const { stackName, qualityMark, poisonEffect, gearBonus, durText, sortedItems } = require('./item-view');
const { InlineKeyboard } = require('grammy');
const knowledgeService = require('../services/knowledgeService');
const houseService = require('../services/houseService');
const items = require('../repositories/items');
const crafting = require('../sim/crafting');
const skillsSim = require('../sim/skills');
const { ActivityError } = require('../services/activityService');
const { RECIPES } = require('../constants/recipes');
const { MASTERY_SUCCESSES } = require('../constants/skills');
const { CombatError } = require('../services/combatService');
const { MovementError } = require('../services/movementService');
const { renderFight } = require('./fight-view');
const { GEAR, SLOTS } = require('../constants/equipment');
const needs = require('../sim/needs');
const { fmt1, forecastScreen, repairLabel, slimeSwitcher } = require('./screens');
const equipment = require('../sim/equipment');
const landService = require('../services/landService');
const gearService = require('../services/gearService');

function registerLifeHandlers(bot, { database, activity, movement, combat, showScreen, showSection, currentSlime }) {
  async function withSlime(ctx, fn) {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    return fn(slime);
  }

  /** Сделать действие; удалось — всплывающее okKey (или своё из answerFor(), если вернёт объект). */
  async function run(ctx, action, okKey, answerFor = () => null) {
    try {
      await action();
      await ctx.answerCallbackQuery(answerFor() || ctx.t(okKey));
    } catch (err) {
      if (!(err instanceof ActivityError)) throw err;
      // Подробности ошибки — в текст (пошлина: металл и сумма; стройка: нужная практика).
      const d = err.details || {};
      const params = {
        amount: d.amount, min: d.min, coin: d.coin ? ctx.t(`item.${d.coin}`) : undefined,
        station: d.station ? ctx.t(`building.${d.station}`) : undefined,
        knowledge: d.knowledge ? ctx.t(`science.k_${d.knowledge}`) : undefined
      };
      await ctx.answerCallbackQuery({ text: ctx.t(`activity.error_${err.code}`, params), show_alert: true });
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

  // Добыть ресурс: из раздела «Дела» (a:g) — экран обновляется на месте; «Ещё раз» из уведомления
  // (a:ga) — «Дела» новым сообщением, шутка остаётся (middlewares/slime-tag.js, GDD §8.1.3).
  bot.callbackQuery(/^a:(g|ga):([a-z_]+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const ok = await run(ctx, () => activity.startGather(slime.id, ctx.match[2]), 'action.started');
    if (ok) await showSection(ctx, 'work', { edit: true });
  }));

  bot.callbackQuery('a:sleep', (ctx) => withSlime(ctx, async (slime) => {
    const ok = await run(ctx, () => activity.startSleep(slime.id), 'action.sleep_started');
    if (ok) await showSection(ctx, 'work', { edit: true });
  }));

  // «Идти и спать» (GDD §3.5.8): в своё убежище в ближайшее место у рода или на рабочее место.
  bot.callbackQuery(/^a:bed:(home|near|work)$/, (ctx) => withSlime(ctx, async (slime) => {
    try {
      const { sleeping } = await movement.goToBed(slime.id, ctx.match[1]);
      await ctx.answerCallbackQuery(ctx.t(sleeping ? 'action.sleep_started' : 'bed.started'));
    } catch (err) {
      if (!(err instanceof MovementError)) throw err;
      await ctx.answerCallbackQuery({ text: ctx.t(`move.error_${err.code}`), show_alert: true });
    }
    await showSection(ctx, 'work', { edit: true });
  }));

  // Раздел «Вещи» (инвентарь) — screens.js; совместимость со старой кнопкой a:inv.
  bot.callbackQuery('a:inv', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showSection(ctx, 'items', { edit: true });
  });

  // Фильтр сумки по категории (GDD §3.13.2); «Всё» — обычный экран m:items.
  bot.callbackQuery(/^a:if:(food|gear|raw|other)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    return showSection(ctx, 'items', { edit: true, params: { category: ctx.match[1] } });
  });

  // Выбросить из сумки (GDD §3.13.2): выбор стопки → «1 шт» или «всё» — безвозвратно.
  bot.callbackQuery('a:dr', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const inv = sortedItems(ctx, await items.listInventory(database, slime.id));
    const kb = new InlineKeyboard();
    inv.forEach((it, i) => {
      kb.text(`${stackName(ctx, it)} ×${it.quantity}`, `a:dr:${it.id}`);
      if (i % 2 === 1) kb.row();
    });
    kb.row().text(ctx.t('common.back'), 'm:items');
    await edit(ctx, ctx.t(inv.length ? 'inventory.drop_title' : 'inventory.empty'), kb);
  }));

  bot.callbackQuery(/^a:dr:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const it = (await items.listInventory(database, slime.id)).find((i) => String(i.id) === ctx.match[1]);
    if (!it) return showSection(ctx, 'items', { edit: true });
    const item = stackName(ctx, it);
    const kb = new InlineKeyboard().text(ctx.t('inventory.drop_one'), `a:drq:${it.id}:1`);
    if (Number(it.quantity) > 1) kb.text(ctx.t('inventory.drop_all', { n: it.quantity }), `a:drq:${it.id}:all`);
    kb.row().text(ctx.t('common.back'), 'a:dr');
    return edit(ctx, ctx.t('inventory.drop_confirm', { item, n: it.quantity }), kb);
  }));

  bot.callbackQuery(/^a:drq:(\d+):(1|all)$/, (ctx) => withSlime(ctx, async (slime) => {
    try {
      const res = await database.transaction((db) => houseService.dropItem(db, slime, ctx.match[1], ctx.match[2] === 'all' ? null : 1));
      await ctx.answerCallbackQuery(ctx.t('inventory.dropped', { item: ctx.t(`item.${res.typeKey}`), n: res.quantity }));
    } catch (err) {
      if (!(err instanceof houseService.HouseError)) throw err;
      await ctx.answerCallbackQuery({ text: ctx.t(`house.error_${err.code}`), show_alert: true });
    }
    return showSection(ctx, 'items', { edit: true });
  }));

  bot.callbackQuery(/^a:eat:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    let res = null;
    const ok = await run(ctx, async () => { res = await activity.eat(slime.id, ctx.match[1]); }, 'inventory.eaten', () => (res?.poison
      ? { text: ctx.t('inventory.poisoned', { name: slime.name, poison: ctx.t(`poison.${res.poison}`), effect: poisonEffect(ctx.t, res.poison) }), show_alert: true }
      : res?.temperament ? { text: ctx.t('inventory.eaten_temperament', { name: slime.name, t: ctx.t(`temperament.${res.temperament}`) }), show_alert: true }
      : res?.restored ? { text: ctx.t(`inventory.eaten_${res.restored}`) } : null));
    if (ok) await showSection(ctx, 'items', { edit: true });
  }));

  // Готовка: рецепты и чего не хватает.
  bot.callbackQuery('a:cook', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const counts = await items.countByType(database, slime.id);
    const hereList = await landService.buildingsHere(database, slime); // на клетке ратуши — и кварталы
    const known = Object.fromEntries((await items.listSkills(database, slime.id)).map((s) => [s.skill, s]));
    const knownSet = new Set((await knowledgeService.knownOf(database, slime.house_id)).map((k) => k.knowledge));
    const lines = [ctx.t('cook.title')];
    const kb = new InlineKeyboard();
    await slimeSwitcher(database, kb, ctx, slime, 'a:cook');
    // Рецепты сгруппированы по навыку ремесла: заголовок — навык, практика и освоение.
    const bySkill = {};
    for (const key of Object.keys(RECIPES)) (bySkill[RECIPES[key].skill] ||= []).push(key);
    for (const [skill, keys] of Object.entries(bySkill)) {
      const s = known[skill];
      lines.push('', ctx.t('cook.skill_header', {
        skill: ctx.t(`skill.${skill}`),
        practice: fmt1(s ? s.practice : 0),
        cap: skillsSim.practiceCap(s?.theory || 0),
        mastery: s?.mastered_at
          ? ctx.t('skills.mastered')
          : ctx.t('skills.mastery_progress', { n: s ? s.manual_successes : 0, max: MASTERY_SUCCESSES })
      }));
      for (const key of keys) {
        const r = RECIPES[key];
        const inputs = Object.entries(r.inputs).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', ');
        const missing = crafting.missingInputs(key, counts);
        const item = ctx.t(`item.${r.output}`) + (r.quantity ? ` ×${r.quantity}` : '');
        // Чеканка и ткачество — только у своего станка (слой 7b).
        const noStation = r.station && !hereList.some((h) => h.usable && h.def.station === r.station);
        lines.push(ctx.t(missing.length ? 'cook.recipe_missing' : 'cook.recipe_ready', { item, inputs, minutes: r.minutes })
          + (r.station ? ` ${ctx.t('cook.needs_station', { station: ctx.t(`building.${r.station}`) })}` : '')
          + (r.knowledge && !knownSet.has(r.knowledge) ? ` ${ctx.t('cook.needs_knowledge', { knowledge: ctx.t(`science.k_${r.knowledge}`) })}` : '')
          + (GEAR[r.output] ? `\n     <i>${gearBonus(ctx, r.output)}</i>` : '')); // что даёт снаряжение (GDD §3.13.1)
        const noKnowledge = r.knowledge && !knownSet.has(r.knowledge);
        if (!missing.length && !noStation && !noKnowledge) kb.text(ctx.t('cook.make', { item }), `a:c:${key}`).row();
      }
    }
    lines.push('', ctx.t('cook.quality_hint'));
    kb.text(ctx.t('common.back'), 'm:work');
    await edit(ctx, lines.join('\n'), kb);
  }));

  bot.callbackQuery(/^a:c:([a-z_]+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const ok = await run(ctx, () => activity.startCraft(slime.id, ctx.match[1]), 'action.started');
    if (ok) await showSection(ctx, 'work', { edit: true });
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
        cap: skillsSim.practiceCap(s.theory || 0),
        mastery: s.mastered_at
          ? ctx.t('skills.mastered')
          : ctx.t('skills.mastery_progress', { n: s.manual_successes, max: MASTERY_SUCCESSES })
      }));
    }
    const kb = new InlineKeyboard();
    await slimeSwitcher(database, kb, ctx, slime, 'a:skills');
    await edit(ctx, lines.join('\n'), kb.text(ctx.t('common.back'), 'm:slime'));
  }));

  // Снаряжение: два набора, снять предмет.
  async function showGear(ctx, slime) {
    const equipped = await items.listEquipped(database, slime.id);
    const bySlot = Object.fromEntries(equipped.map((i) => [i.equipped_slot, i]));
    const lines = [ctx.t('gear.title')];
    const kb = new InlineKeyboard();
    await slimeSwitcher(database, kb, ctx, slime, 'a:gear');
    kb.text(ctx.t('gear.btn_best'), 'a:eqb');
    if (equipped.length > 1) kb.text(ctx.t('gear.btn_off_all'), 'a:uqa');
    kb.row();
    for (const set of ['combat', 'civil']) {
      lines.push('', ctx.t(`gear.set_${set}`));
      for (const slot of SLOTS[set]) {
        const it = bySlot[slot];
        if (!it) continue;
        lines.push(ctx.t('gear.slot_item', {
          slot: ctx.t(`slot.${slot}`), item: stackName(ctx, it),
          dur: durText(ctx.t, equipment.shownDurability(it.durability), equipment.maxDurability(it)),
          bonus: gearBonus(ctx, it.type_key, it.quality) // что даёт (GDD §3.13.1)
        }));
        kb.text(ctx.t('gear.unequip', { item: ctx.t(`item.${it.type_key}`) }), `a:uq:${slot}`).row();
        const plan = equipment.repairPlan(it);
        if (plan) kb.text(repairLabel(ctx, it, plan), `a:rp:${it.id}`).row();
      }
      if (!SLOTS[set].some((slot) => bySlot[slot])) lines.push(ctx.t('gear.empty'));
    }
    kb.text(ctx.t('common.back'), 'm:items');
    await edit(ctx, lines.join('\n'), kb);
  }

  // Починка (GDD §4.2; слой 6b).
  bot.callbackQuery(/^a:rp:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const ok = await run(ctx, () => activity.startRepair(slime.id, Number(ctx.match[1])), 'action.started');
    if (ok) await showSection(ctx, 'items', { edit: true });
  }));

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

  // «Надеть лучшее» (сумка и свои склады здесь) и «Снять всё» (GDD §3.13.1).
  async function gearAll(ctx, slime, fn, textOf) {
    let res;
    try {
      res = await fn(database, slime.id);
    } catch (err) {
      if (!(err instanceof gearService.GearError)) throw err;
      return ctx.answerCallbackQuery({ text: ctx.t('gear.cannot'), show_alert: true });
    }
    await ctx.answerCallbackQuery({ text: textOf(res), show_alert: true });
    return showGear(ctx, slime);
  }
  bot.callbackQuery('a:eqb', (ctx) => withSlime(ctx, (slime) => gearAll(ctx, slime, gearService.wearBest, ({ worn, skipped }) => [
    ...(worn.length ? [ctx.t('gear.best_done', { list: worn.map((k) => ctx.t(`item.${k}`)).join(', ') })] : []),
    ...(skipped ? [ctx.t('gear.best_no_room', { n: skipped })] : []),
    ...(!worn.length && !skipped ? [ctx.t('gear.best_none')] : [])
  ].join('\n'))));
  bot.callbackQuery('a:uqa', (ctx) => withSlime(ctx, (slime) => gearAll(ctx, slime, gearService.takeOffAll, ({ count }) => ctx.t('gear.off_all_done', { n: count }))));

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

  // Охота (GDD §3.6.1): дичь есть — бой сразу (сообщение боя приходит тут же); нет — поиск
  // положенное время и сообщение «не нашли».
  bot.callbackQuery('a:hunt', (ctx) => withSlime(ctx, async (slime) => {
    let r;
    try {
      r = await combat.startHunt(slime.id);
    } catch (err) {
      if (!(err instanceof CombatError)) throw err;
      return ctx.answerCallbackQuery({ text: ctx.t(`fight.error_${err.code}`), show_alert: true });
    }
    await ctx.answerCallbackQuery(r.found ? ctx.t('hunt.found_toast') : ctx.t('hunt.searching'));
    return showSection(ctx, 'work', { edit: true });
  }));

  // Рейд-босс территории (GDD §3.6.1): бой вручную, здоровье босса общее.
  bot.callbackQuery(/^r:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    let started;
    try {
      started = await combat.startRaid(slime.id, Number(ctx.match[1]));
    } catch (err) {
      if (!(err instanceof CombatError)) throw err;
      return ctx.answerCallbackQuery({ text: ctx.t(`fight.error_${err.code}`), show_alert: true });
    }
    await ctx.answerCallbackQuery(ctx.t('raid.started'));
    const view = fightView(ctx, slime, {
      outcome: 'start', activity: started.activity, monster: started.activity.monster, hp: started.hp, hpMax: started.hpMax,
      stamina: started.stamina, staminaMax: started.staminaMax
    });
    return ctx.reply(view.text, { parse_mode: 'HTML', reply_markup: view.keyboard });
  }));

  // Прогноз погоды и сезона (GDD §3.11.5).
  bot.callbackQuery('w:fc', async (ctx) => {
    await ctx.answerCallbackQuery();
    const { text, keyboard } = forecastScreen(ctx);
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  });

  bot.callbackQuery('f:view', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    if (slime.activity?.type !== 'fight') return showScreen(ctx);
    const now = new Date();
    const max = needs.maxStats(slime.food_slots, now);
    const hp = needs.currentHp({ hp: slime.hp, hpAt: slime.hp_at, max: max.hp, now, sickUntil: slime.sick_until, sleeping: slime.activity?.type === 'sleep' });
    const stamina = needs.currentStamina({ stamina: slime.stamina, staminaAt: slime.stamina_at, max: max.stamina, now });
    const view = fightView(ctx, slime, {
      outcome: 'continue', activity: slime.activity, monster: slime.activity.monster, round: slime.activity.last, hp, hpMax: max.hp,
      stamina, staminaMax: max.stamina // ⚡ и «сил только на блок» — как на экране хода (баг-репорт 2026-12-15)
    });
    return ctx.reply(view.text, { parse_mode: 'HTML', reply_markup: view.keyboard });
  }));

  bot.callbackQuery(/^f:(melee|ranged|block|flee)$/, (ctx) => withSlime(ctx, async (slime) => {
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
