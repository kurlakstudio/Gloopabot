'use strict';

// Практика навыка вне занятий с таймером (торговля на рынке, странствие за шаг): прирост с учётом
// отдыха, освоение — только вручную, первое освоение на сервере — в ленту мира.

const items = require('../repositories/items');
const players = require('../repositories/players');
const events = require('../repositories/events');
const skills = require('../sim/skills');
const worldFeed = require('./worldFeedService');
const { REST } = require('../constants/buildings');

async function practice(db, slime, skill, { success = true, manual, now }) {
  const before = await items.getSkill(db, slime.id, skill);
  const rested = slime.rested_until && new Date(slime.rested_until) > now ? 1 + Number(slime.rest_bonus ?? REST.bonus) : 1;
  const after = skills.applyAction(before, { success, manual, now, multiplier: rested });
  await items.saveSkill(db, slime.id, skill, after, now);
  await worldFeed.onSkillProgress(db, slime, skill, before, after); // первым в мире на вехе — в летопись
  if (after.justMastered) {
    await worldFeed.onSkillMastered(db, slime, skill);
    const owner = await players.getSlimeOwner(db, slime.id);
    await events.enqueueMessage(db, { chatId: owner.user_id, payload: { key: 'skill.mastered', slimeId: slime.id, params: { name: slime.name }, keys: { skill: `skill.${skill}` } } });
    await require('./tutorialService').complete(db, { userId: owner.user_id, step: 'master', now }); // путь новичка (GDD §9.2)
  }
  return after;
}

module.exports = { practice };
