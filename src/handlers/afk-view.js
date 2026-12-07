'use strict';

// Тексты раздела 🧠 АФК: описание шагов, сценариев, вдохновения (техдизайн слоя 3, §10).

const behaviorSim = require('../sim/behavior');
const { escapeHtml } = require('../utils/html');
const { AFK } = require('../constants/afk');

/** Шаг сценария одной строкой. */
function stepText(t, step, targetsNames = {}) {
  if (step.type === 'go') {
    const where = step.target.kind === 'starter' ? t('afk.target_starter')
      : step.target.kind === 'origin' ? t('afk.target_origin')
        : `«${escapeHtml(targetsNames[step.target.id] || '?')}»`;
    return t('afk.step_go', { where });
  }
  if (step.type === 'gather') {
    const until = step.until.kind === 'count'
      ? t('afk.until_count', { n: step.until.n }) : t('afk.until_times', { n: step.until.n });
    return t('afk.step_gather', { item: t(`item.${step.resource}`), until });
  }
  if (step.type === 'craft') {
    const until = step.until.kind === 'materials' ? t('afk.until_materials') : t('afk.until_times', { n: step.until.n });
    return t('afk.step_craft', { item: t(`item.${step.recipe}`), until });
  }
  if (step.type === 'hunt') {
    const until = step.until.kind === 'wins' ? t('afk.until_wins', { n: step.until.n }) : t('afk.until_hp', { n: step.until.pct });
    return t('afk.step_hunt', { until, tactic: t(`afk.tactic_${step.tactic || 'counter'}`) });
  }
  if (step.type === 'eat') return t('afk.step_eat');
  return '?';
}

/** Состояние вдохновения (до слоя 5 — режимом сервера). */
function inspirationText(t, slime, now = new Date()) {
  if (process.env.INSPIRATION_MODE === 'test') return t('afk.inspiration_test');
  const left = AFK.trialDays - Math.floor((now - new Date(slime.created_at)) / (24 * 60 * 60 * 1000));
  return left > 0 ? t('afk.inspiration_trial', { days: left }) : t('afk.inspiration_none');
}

/** Пометка сценария: включён, выключен или заблокирован неосвоенными навыками. */
function scenarioMark(t, sc, mastered) {
  const missing = behaviorSim.missingMastery(sc, mastered);
  if (missing.length) return t('afk.mark_locked', { skills: missing.map((s) => t(`skill.${s}`)).join(', ') });
  return sc.enabled ? '✅' : '⏸';
}

module.exports = { stepText, inspirationText, scenarioMark };
