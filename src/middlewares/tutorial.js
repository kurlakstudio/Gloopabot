'use strict';

// Путь новичка (GDD §9.4): ctx.tutorial — состояние пути игрока, ctx.unlocked(возможность),
// ctx.menuSections — видимые кнопки нижнего меню. Кнопка скрытой возможности из старого сообщения
// или кнопка меню скрытого раздела — короткий ответ «пока рано» с текущим шагом, дальше не идёт.

const players = require('../repositories/players');
const sim = require('../sim/tutorial');
const { SECTIONS, SECTION_ORDER, ACTIVE_INDICATOR } = require('../constants/menu');

/** Повесить на ctx состояние пути (и в тестах: без middleware). */
function attachTutorial(ctx, tutorial) {
  ctx.tutorial = sim.normalize(tutorial);
  ctx.unlocked = (feature) => sim.unlocked(ctx.tutorial, feature);
  ctx.menuSections = sim.visibleSections(ctx.tutorial, SECTION_ORDER);
}

/** Раздел меню по тексту кнопки нижней клавиатуры («🗺», «🔸🗺», «🗺 Карта»). */
function sectionOfText(text) {
  const s = String(text || '').replace(ACTIVE_INDICATOR, '').trim();
  for (const [key, emoji] of Object.entries(SECTIONS)) if (s === emoji || s.startsWith(`${emoji} `)) return key;
  return null;
}

function tutorialMiddleware({ database }) {
  return async (ctx, next) => {
    attachTutorial(ctx, { skipped: 'legacy' }); // без базы или игрока — всё открыто
    if (ctx.from && database.isEnabled?.() !== false) {
      try {
        const user = ctx.user || await players.getUser(database, ctx.from.id);
        if (user) attachTutorial(ctx, user.tutorial);
      } catch (err) {
        // База недоступна — экраны сами скажут, что не готово.
      }
    }
    if (sim.isDone(ctx.tutorial)) return next();
    const step = sim.currentStep(ctx.tutorial);
    const tooEarly = () => ctx.t('tutorial.too_early', { n: sim.stepNumber(step), total: sim.STEPS.length, step: ctx.t(`tutorial.hint_${step}`) });
    if (ctx.callbackQuery?.data) {
      const feature = sim.featureOfCallback(ctx.callbackQuery.data);
      if (feature && !ctx.unlocked(feature)) {
        await ctx.answerCallbackQuery({ text: tooEarly(), show_alert: true });
        return undefined;
      }
    } else if (ctx.message?.text && ctx.chat?.type === 'private') {
      const section = sectionOfText(ctx.message.text);
      if (section && !ctx.unlocked(`menu.${section}`)) {
        await ctx.reply(tooEarly());
        return undefined;
      }
    }
    return next();
  };
}

module.exports = { tutorialMiddleware, attachTutorial, sectionOfText };
