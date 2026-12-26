'use strict';

// Навыки (GDD §5, техдизайн слоя 2, §5). Стартовые значения баланса.

// Навыки слоя 2 и их ветки (GDD §5.2).
const SKILLS = Object.freeze({
  foraging:    { branch: 'work' },
  woodcutting: { branch: 'work' },
  mining:      { branch: 'work' },
  fishing:     { branch: 'work' },
  cooking:     { branch: 'work' },
  carpentry:   { branch: 'work' },
  tanning:     { branch: 'work' },
  smithing:    { branch: 'work' },
  construction: { branch: 'work' },
  minting:     { branch: 'work' },
  weaving:     { branch: 'work' },
  pottery:     { branch: 'work' },     // гончар: глина → керамика (GDD §3.9.9)
  farming:     { branch: 'work' },
  husbandry:   { branch: 'work' },     // пастух и птичник (GDD §3.9.11)
  travel:      { branch: 'work' },
  trading:     { branch: 'social' },
  scholarship: { branch: 'work' },
  sweeping:    { branch: 'work' },     // городское дело «дворник» (слой 9d)
  healing:     { branch: 'work' },     // городское дело «лекарь» (слой 9d)
  questing:    { branch: 'social' },
  management:  { branch: 'social' },  // смотритель усадьбы: шанс медной монеты (GDD §3.14.3)
  persuasion:  { branch: 'social' },
  tactics:     { branch: 'pvp' },
  ambush:      { branch: 'pvp' },
  siege:       { branch: 'pvp' },
  guarding:    { branch: 'pvp' },
  hunting:     { branch: 'pve' },
  stealth:     { branch: 'pve' },   // скрытность: прокрасться мимо босса на охоте
  health:      { branch: 'pve' },   // здоровье: растёт после отравлений, снижает их шанс (GDD §3.5.2)
  melee:       { branch: 'combat_core' },
  ranged:      { branch: 'combat_core' },
  block:     { branch: 'combat_core' },
  flee:      { branch: 'combat_core' }  // бегство: шанс сбежать из боя растёт с практикой (GDD §3.12.3)
});

const PRACTICE_MAX = 1000;

// Вехи практики (GDD §5.1.2). Первую веху тестовый сервер поднимает до 100 —
// книг нет до слоя 8 (техдизайн слоя 2, §12). Боевое значение — 20.
const FIRST_MILESTONE = Number(process.env.SKILL_FIRST_MILESTONE) || 20;
const MILESTONES = Object.freeze(
  [FIRST_MILESTONE, 50, 100, 200, 350, 500, 700, 1000]
    .filter((m, i, arr) => i === 0 || m > arr[0])
);

// Освоение: N удачных ручных действий (GDD §3.4.2).
const MASTERY_SUCCESSES = 5;

// Прирост за удачное действие: base / (1 + practice / softness) — каждый пункт дольше (GDD §5.1.1).
const PRACTICE_GAIN = Object.freeze({ base: 1.0, softness: 100, failureShare: 0.5 });

module.exports = { SKILLS, PRACTICE_MAX, MILESTONES, MASTERY_SUCCESSES, PRACTICE_GAIN };
