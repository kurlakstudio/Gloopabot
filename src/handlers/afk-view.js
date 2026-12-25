'use strict';

const inspirationSim = require('../sim/inspiration');

// Тексты раздела 🧠 АФК: описание шагов, сценариев, вдохновения (техдизайн слоя 3, §10).

const behaviorSim = require('../sim/behavior');
const { RECIPES } = require('../constants/recipes');
const { QUALITY_ICON } = require('../constants/items');
const { escapeHtml } = require('../utils/html');

/** Шаг сценария одной строкой. */
function stepText(t, step, targetsNames = {}) {
  if (step.type === 'go') {
    const where = step.target.kind === 'starter' ? t('afk.target_starter')
      : step.target.kind === 'origin' ? t('afk.target_origin')
        : step.target.kind === 'shelter' ? t('afk.target_shelter')
          : step.target.kind === 'storage' ? t('afk.target_storage')
            : step.target.kind === 'building' ? t('afk.target_building', { name: escapeHtml(targetsNames[`b${step.target.id}`] || '?') })
              : step.target.kind === 'waypoint' ? `📍 ${escapeHtml(targetsNames[`m${step.target.id}`] || '?')}`
              : `«${escapeHtml(targetsNames[step.target.id] || '?')}»`;
    return t('afk.step_go', { where });
  }
  if (step.type === 'gather') {
    const until = step.until.kind === 'count' ? t('afk.until_count', { n: step.until.n })
      : step.until.kind === 'full' ? t('afk.until_full') : t('afk.until_times', { n: step.until.n });
    return t('afk.step_gather', { item: t(`item.${step.resource}`), until });
  }
  if (step.type === 'craft') {
    const until = step.until.kind === 'materials' ? t('afk.until_materials') : t('afk.until_times', { n: step.until.n });
    const r = RECIPES[step.recipe];
    // Еду готовят, остальное мастерят (кулинария — тоже ремесло, но слово другое).
    return t(r?.skill === 'cooking' ? 'afk.step_cook' : 'afk.step_craft', { item: t(`item.${r?.output || step.recipe}`), until });
  }
  if (step.type === 'hunt') {
    const until = step.until.kind === 'wins' ? t('afk.until_wins', { n: step.until.n }) : t('afk.until_hp', { n: step.until.pct });
    return t('afk.step_hunt', { until, tactic: t(`afk.tactic_${step.tactic || 'counter'}`) });
  }
  if (step.type === 'eat') return t('afk.step_eat');
  if (step.type === 'eat_store') {
    const food = step.food === 'any' ? t('afk.eat_store_any', { n: step.slots }) : t(`item.${step.food}`);
    return t('afk.step_eat_store', { food, quality: step.minQuality > 1 ? t('afk.eat_store_quality', { icon: QUALITY_ICON[step.minQuality] }) : '' });
  }
  if (step.type === 'store') return t('afk.step_store', { what: step.resource === 'all' ? t('afk.all_but_food') : t(`item.${step.resource}`) });
  if (step.type === 'fetch') return t('afk.step_fetch', { item: t(`item.${step.resource}`), n: step.n });
  if (step.type === 'sell') return t('afk.step_sell', { item: t(`item.${step.resource}`), n: step.n, price: step.price, coin: t(`item.${step.coin}`) });
  if (step.type === 'collect') return t('afk.step_collect');
  if (step.type === 'deliver') return t('afk.step_deliver');
  if (step.type === 'build') return t('afk.step_build');
  if (step.type === 'quest') return t('afk.step_quest', { id: step.questId });
  if (step.type === 'siege') return t('afk.step_siege');
  if (step.type === 'city') return t(`afk.step_city_${step.role}`, { until: t('afk.until_times', { n: step.until?.n || 1 }) });
  if (step.type === 'research') return t('afk.step_research', { until: t('afk.until_times', { n: step.until?.n || 1 }) });
  return '?';
}

/** Сколько осталось до даты: «23 дн.» / «5 ч» / «40 мин». */
function leftText(t, until, now = new Date()) {
  const ms = new Date(until).getTime() - new Date(now).getTime();
  const min = Math.max(1, Math.ceil(ms / 60000));
  if (min >= 48 * 60) return t('inspiration.left_days', { n: Math.floor(min / 1440) });
  if (min >= 60) return t('inspiration.left_hours', { n: Math.floor(min / 60) });
  return t('inspiration.left_minutes', { n: min });
}

/** Состояние вдохновения слайма одной строкой (техдизайн слоя 5). */
function inspirationText(t, slime, now = new Date()) {
  if (inspirationSim.testMode()) return t('afk.inspiration_test');
  if (!inspirationSim.isActive(slime, now)) return t('afk.inspiration_none');
  const key = slime.inspiration_source === 'trial' ? 'afk.inspiration_trial' : 'afk.inspiration_active';
  return t(key, { left: leftText(t, slime.inspired_until, now) });
}

/** Пометка сценария: включён, выключен или заблокирован неосвоенными навыками. */
function scenarioMark(t, sc, mastered) {
  const missing = behaviorSim.missingMastery(sc, mastered);
  if (missing.length) return t('afk.mark_locked', { skills: missing.map((s) => t(`skill.${s}`)).join(', ') });
  return sc.enabled ? '✅' : '⏸';
}

module.exports = { stepText, inspirationText, scenarioMark, leftText };
