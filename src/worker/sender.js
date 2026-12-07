'use strict';

// Отправитель исходящих сообщений из outbox (техдизайн слоя 1, §2).
// Текст переводится на языке игрока в момент отправки; троттлинг — в api бота.

const events = require('../repositories/events');
const { translate, normalizeLanguage } = require('../locales');
const { SENDER } = require('../constants/sim');

/** Собрать текст сообщения из payload { key, params, localized }. */
function renderMessage(payload, language) {
  const lang = normalizeLanguage(language);
  const params = { ...(payload.params || {}) };
  // localized: значения на двух языках (названия мест из БД) — берём язык игрока.
  for (const [name, variants] of Object.entries(payload.localized || {})) {
    params[name] = (variants && (variants[lang] || variants.ru)) || '';
  }
  return translate(lang, payload.key, params);
}

function createSender({ database, api, config = SENDER, logger = console }) {
  let timer = null;
  let running = false;

  async function runOnce() {
    return database.transaction(async (db) => {
      const batch = await events.claimOutboxBatch(db, config.batchSize);
      for (const msg of batch) {
        try {
          await api.sendMessage(msg.chat_id, renderMessage(msg.payload, msg.language), { parse_mode: 'HTML' });
          await events.markOutboxSent(db, msg.id);
        } catch (err) {
          logger.error(`[SENDER] Не отправлено сообщение #${msg.id}:`, err.message);
          await events.markOutboxFailedAttempt(db, msg.id, config.maxAttempts);
        }
      }
      return batch.length;
    });
  }

  function start() {
    timer = setInterval(async () => {
      if (running) return;
      running = true;
      try {
        await runOnce();
      } catch (err) {
        logger.error('[SENDER] Сбой цикла:', err);
      } finally {
        running = false;
      }
    }, config.pollIntervalMs);
  }

  async function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    while (running) await new Promise((r) => setTimeout(r, 50));
  }

  return { runOnce, start, stop };
}

module.exports = { createSender, renderMessage };
