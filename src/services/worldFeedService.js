'use strict';

// Лента мира (GDD §8.2.2; техдизайн слоя 4, §6): публикации бота в общей группе Telegram.
// Одна группа (WORLD_FEED_CHAT_ID) с темами RU и EN: каждое событие — в обе на своём языке.
// Как фид рыбалки Farm-tg: без настроенной группы или при BOT_ENV=test — не публикуем.

const events = require('../repositories/events');
const players = require('../repositories/players');

function feedTargets() {
  const chatId = Number(process.env.WORLD_FEED_CHAT_ID);
  if (!chatId || process.env.BOT_ENV === 'test') return [];
  return [
    { lang: 'ru', thread: Number(process.env.WORLD_FEED_THREAD_RU) || null },
    { lang: 'en', thread: Number(process.env.WORLD_FEED_THREAD_EN) || null }
  ].map((t) => ({ ...t, chatId }));
}

/** Поставить событие ленты в очередь отправки (в обе языковые темы). */
async function publish(db, { key, params = {}, keys = {}, localized = {} }) {
  for (const t of feedTargets()) {
    await events.enqueueMessage(db, {
      chatId: t.chatId,
      kind: 'feed',
      payload: { key, params, keys, localized, lang: t.lang, thread: t.thread }
    });
  }
}

/**
 * Освоение навыка: запись в журнал и, если на сервере это впервые, — в ленту мира.
 * @returns {boolean} первым ли на сервере
 */
async function onSkillMastered(db, slime, skill) {
  const owner = await players.getSlimeOwner(db, slime.id);
  await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'skill.mastered', params: { skill } });
  const { rowCount } = await db.query(
    'INSERT INTO world_firsts (key, slime_id) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING',
    [`mastery:${skill}`, slime.id]
  );
  if (rowCount === 1) {
    await publish(db, { key: 'feed.first_mastery', params: { name: slime.name }, keys: { skill: `skill.${skill}` } });
    return true;
  }
  return false;
}

module.exports = { publish, onSkillMastered, feedTargets };
