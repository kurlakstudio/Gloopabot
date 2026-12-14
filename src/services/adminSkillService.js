'use strict';

// /admin_master <навык> — для проверки на стенде: у выбранного слайма навык освоен (как после
// MASTERY_SUCCESSES ручных успехов), чтобы поставить его в сценарий и включить АФК (GDD §5).
// Практику не меняет; уже освоенный — без изменений. Других слаймов не трогает.

const items = require('../repositories/items');
const { SKILLS, MASTERY_SUCCESSES, PRACTICE_MAX } = require('../constants/skills');

function skillKeys() {
  return Object.keys(SKILLS);
}

/** @returns {{ already: boolean }} */
async function masterSkill(db, slimeId, skill, now) {
  const cur = await items.getSkill(db, slimeId, skill);
  if (cur.mastered_at) return { already: true };
  await items.saveSkill(db, slimeId, skill, {
    practice: cur.practice,
    manual_successes: Math.max(Number(cur.manual_successes) || 0, MASTERY_SUCCESSES),
    mastered_at: now
  }, now);
  return { already: false };
}

/**
 * /admin_practice <навык> <n> — у выбранного слайма практика навыка ровно n (0..PRACTICE_MAX):
 * дойти до вехи и проверить «Грамотность» и книги на стенде (GDD §5.1.2). Освоение и теорию не
 * трогает; повтор с тем же n — без изменений. Других слаймов не трогает.
 * @returns {{ practice: number }}
 */
async function setPractice(db, slimeId, skill, n, now) {
  const cur = await items.getSkill(db, slimeId, skill);
  if (Number(cur.practice) === n) return { practice: n };
  await items.saveSkill(db, slimeId, skill, {
    practice: n, manual_successes: Number(cur.manual_successes) || 0, mastered_at: cur.mastered_at || null
  }, now);
  return { practice: n };
}

module.exports = { masterSkill, setPractice, skillKeys, PRACTICE_MAX };
