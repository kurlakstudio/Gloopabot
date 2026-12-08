'use strict';

// Рост практики, вехи и освоение (GDD §3.4.2, §5.1; техдизайн слоя 2, §5).

const { PRACTICE_MAX, MILESTONES, MASTERY_SUCCESSES, PRACTICE_GAIN } = require('../constants/skills');

/**
 * Предел роста практики: следующая неоткрытая веха.
 * @param {number} openedMilestones сколько вех открыто книгами (теория навыка, слой 8a)
 */
function practiceCap(openedMilestones = 0) {
  return MILESTONES[Math.min(openedMilestones, MILESTONES.length - 1)] ?? PRACTICE_MAX;
}

/** Прирост практики за действие: каждый следующий пункт дороже. */
function practiceGain(practice, success) {
  const g = PRACTICE_GAIN.base / (1 + practice / PRACTICE_GAIN.softness);
  return success ? g : g * PRACTICE_GAIN.failureShare;
}

/**
 * Применить результат действия к навыку.
 * @param {{practice:number, manual_successes:number, mastered_at:Date|null}} skill
 * @param {{success:boolean, manual:boolean, now:Date, openedMilestones?:number, multiplier?:number}} action
 *   multiplier — бонус к приросту (отдых после сна в убежище, слой 7b)
 * @returns {{practice, manual_successes, mastered_at, justMastered:boolean, atMilestone:boolean}}
 */
function applyAction(skill, { success, manual, now, openedMilestones = Number(skill.theory || 0), multiplier = 1 }) {
  const cap = practiceCap(openedMilestones);
  // Рост упирается в веху, но не уменьшает уже набранное (практика выше вехи бывает после смены
  // SKILL_FIRST_MILESTONE или из старых данных — срезать её нельзя).
  const current = Number(skill.practice);
  const practice = Math.max(current, Math.min(cap, current + practiceGain(current, success) * multiplier));
  let manualSuccesses = skill.manual_successes;
  let masteredAt = skill.mastered_at;
  let justMastered = false;
  if (manual && success && !masteredAt) {
    manualSuccesses += 1;
    if (manualSuccesses >= MASTERY_SUCCESSES) {
      masteredAt = now;
      justMastered = true;
    }
  }
  return {
    practice,
    manual_successes: manualSuccesses,
    mastered_at: masteredAt,
    justMastered,
    atMilestone: practice >= cap
  };
}

module.exports = { practiceCap, practiceGain, applyAction };
