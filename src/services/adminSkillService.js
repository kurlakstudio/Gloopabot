'use strict';

// /admin_master <навык> — для проверки на стенде: у выбранного слайма навык освоен (как после
// MASTERY_SUCCESSES ручных успехов), чтобы поставить его в сценарий и включить АФК (GDD §5).
// Практику не меняет; уже освоенный — без изменений. Других слаймов не трогает.

const items = require('../repositories/items');
const { SKILLS, MASTERY_SUCCESSES } = require('../constants/skills');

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

module.exports = { masterSkill, skillKeys };
