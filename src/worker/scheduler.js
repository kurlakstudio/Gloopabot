'use strict';

// Планировщик запланированных событий (GDD §13.2, техдизайн слоя 1, §3).
// Каждое событие — своя транзакция: обработчик меняет мир и событие закрывается атомарно.

const events = require('../repositories/events');
const { SCHEDULER } = require('../constants/sim');

/**
 * @param {object} deps
 * @param {object} deps.database  { transaction, query }
 * @param {object} deps.clock     { now }
 * @param {Object<string, (db, event) => Promise<'done'|'cancelled'>>} deps.handlers по типу события
 */
function createScheduler({ database, clock, handlers, config = SCHEDULER, logger = console }) {
  let timer = null;
  let running = false;

  /** Обработать одно созревшее событие. @returns {boolean} было ли событие */
  async function processOne() {
    let failed = null;
    const hadEvent = await database.transaction(async (db) => {
      const event = await events.claimDueEvent(db, clock.now());
      if (!event) return false;
      const handler = handlers[event.type];
      if (!handler) {
        await events.markEventDone(db, event.id, 'failed');
        logger.error(`[SCHEDULER] Нет обработчика для события ${event.type} #${event.id}`);
        return true;
      }
      // Ошибка обработчика должна откатить его изменения, но не потерять событие:
      // откатываемся к точке сохранения и записываем попытку в той же транзакции.
      await db.query('SAVEPOINT handler');
      try {
        const status = await handler(db, event);
        await events.markEventDone(db, event.id, status === 'cancelled' ? 'cancelled' : 'done');
      } catch (err) {
        await db.query('ROLLBACK TO SAVEPOINT handler');
        failed = { event, err };
        await events.markEventFailedAttempt(db, event.id, {
          error: err,
          retryAt: new Date(clock.now().getTime() + config.retryDelayMs),
          maxAttempts: config.maxAttempts
        });
      }
      return true;
    });
    if (failed) logger.error(`[SCHEDULER] Ошибка события ${failed.event.type} #${failed.event.id}:`, failed.err);
    return hadEvent;
  }

  /** Обработать до batchSize созревших событий. @returns {number} сколько обработано */
  async function runOnce() {
    let count = 0;
    while (count < config.batchSize && await processOne()) count++;
    return count;
  }

  function start() {
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        await runOnce();
      } catch (err) {
        logger.error('[SCHEDULER] Сбой цикла:', err);
      } finally {
        running = false;
      }
    };
    timer = setInterval(tick, config.pollIntervalMs);
  }

  async function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    while (running) await new Promise((r) => setTimeout(r, 50));
  }

  return { processOne, runOnce, start, stop };
}

module.exports = { createScheduler };
