'use strict';

// Процесс worker (GDD §13.3): планировщик событий и отправка исходящих сообщений.

require('dotenv').config();

const { Api } = require('grammy');
const { autoRetry } = require('@grammyjs/auto-retry');
const { apiThrottler } = require('@grammyjs/transformer-throttler');

const database = require('./src/services/database');
const { systemClock } = require('./src/sim/clock');
const { createMovementService } = require('./src/services/movementService');
const { createActivityService } = require('./src/services/activityService');
const { createCombatService } = require('./src/services/combatService');
const { createAfkService } = require('./src/services/afkService');
const { createDigestService } = require('./src/services/digestService');
const { createInspirationService } = require('./src/services/inspirationService');
const worldService = require('./src/services/worldService');
const landService = require('./src/services/landService');
const jobService = require('./src/services/jobService');
const decreeService = require('./src/services/decreeService');
const houseService = require('./src/services/houseService');
const settlementService = require('./src/services/settlementService');
const questService = require('./src/services/questService');
const { createPvpService } = require('./src/services/pvpService');
const auctionService = require('./src/services/auctionService');
const warService = require('./src/services/warService');
const realmService = require('./src/services/realmService');
const { createTradeService } = require('./src/services/tradeService');
const events = require('./src/repositories/events');
const { createScheduler } = require('./src/worker/scheduler');
const { createSender } = require('./src/worker/sender');
const { createMapPhotoService } = require('./src/services/mapPhotoService');

async function main() {
  if (!process.env.BOT_TOKEN) throw new Error('BOT_TOKEN не задан');
  await database.init();
  if (!database.isEnabled()) throw new Error('Worker не работает без DATABASE_URL');

  const api = new Api(process.env.BOT_TOKEN);
  api.config.use(apiThrottler());
  api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 30 }));

  const movement = createMovementService({ database, clock: systemClock });
  const activity = createActivityService({ database, clock: systemClock });
  const combat = createCombatService({ database, clock: systemClock });
  const afk = createAfkService({ database, clock: systemClock, movement, activity, combat });
  const digest = createDigestService({ database, clock: systemClock });
  const inspiration = createInspirationService({ database, clock: systemClock });
  const trade = createTradeService({ database, clock: systemClock });
  const pvp = createPvpService({ database, clock: systemClock, activity, combat });
  const scheduler = createScheduler({
    database,
    clock: systemClock,
    handlers: {
      [movement.STEP_EVENT]: movement.handleStepEvent,
      [activity.ACTIVITY_EVENT]: activity.handleActivityEvent,
      [combat.TURN_EVENT]: combat.handleTurnEvent,
      [combat.REVIVE_EVENT]: combat.handleReviveEvent,
      [combat.SEARCH_EVENT]: combat.handleSearchEvent,
      [afk.THINK_EVENT]: afk.handleThinkEvent,
      [afk.AUTOPLAY_TICK]: afk.handleAutoplayTick,
      [digest.DIGEST_EVENT]: digest.handleDigestEvent,
      [inspiration.END_EVENT]: inspiration.handleEndEvent,
      [inspiration.WARN_EVENT]: inspiration.handleWarnEvent,
      [trade.EXPIRE_EVENT]: trade.handleExpireEvent,
      [questService.EXPIRE_EVENT]: questService.handleExpireEvent,
      [pvp.TURN_EVENT]: pvp.handleTurnEvent,
      [realmService.ALLIANCE_END_EVENT]: (db, event) => realmService.handleAllianceEnd(db, event, systemClock.now()),
      [warService.TICK_EVENT]: (db, event) => warService.handleTickEvent(db, event, systemClock.now()),
      [auctionService.END_EVENT]: (db, event) => auctionService.handleEndEvent(db, event, systemClock.now()),
      [houseService.UPKEEP_EVENT]: (db, event) => houseService.handleUpkeepEvent(db, event, systemClock.now()),
      [settlementService.TICK_EVENT]: (db, event) => settlementService.handleTickEvent(db, event, systemClock.now()),
      [landService.LAND_CHECK_EVENT]: (db, event) => landService.handleLandCheckEvent(db, event, systemClock.now()),
      [decreeService.UPKEEP_EVENT]: (db, event) => decreeService.handleUpkeepEvent(db, event, systemClock.now()),
      [jobService.CHECK_EVENT]: (db, event) => jobService.handleCheckEvent(db, event, systemClock.now()),
      [worldService.SEASON_EVENT]: (db, event) => worldService.handleSeasonEvent(db, event, systemClock.now())
    }
  });
  // Сообщение «дошёл» — с картой окрестности (GDD §15.5).
  const sender = createSender({ database, api, mapPhoto: createMapPhotoService() });

  // Сводки всем игрокам без расписания; очистка старого журнала — сейчас и раз в 6 часов.
  console.log(`[WORKER] Сводок поставлено: ${await digest.bootstrap()}`);
  await digest.cleanupJournal();
  await database.transaction((db) => worldService.scheduleNextSeason(db, systemClock.now()));
  await database.transaction((db) => landService.scheduleLandCheck(db, systemClock.now()));
  await database.transaction((db) => jobService.scheduleCheck(db, systemClock.now())); // сутки работников (GDD §3.14.2)
  // Самоиграйка (GDD §3.5.7): поиск простаивающих слаймов — одно отложенное событие на мир.
  await database.transaction(async (db) => {
    const { rows } = await db.query("SELECT 1 FROM scheduled_events WHERE type = $1 AND status = 'pending' LIMIT 1", [afk.AUTOPLAY_TICK]);
    if (!rows.length) await events.scheduleEvent(db, { type: afk.AUTOPLAY_TICK, dueAt: systemClock.now(), payload: {} });
  });
  await database.transaction((db) => houseService.scheduleUpkeep(db, systemClock.now()));
  await database.transaction((db) => settlementService.scheduleTick(db, systemClock.now()));
  const cleanup = setInterval(() => digest.cleanupJournal().catch((err) => console.error('[WORKER] Очистка журнала:', err)), 6 * 60 * 60 * 1000);

  scheduler.start();
  sender.start();
  console.log('[WORKER] Запущен');

  const shutdown = async (signal) => {
    console.log(`[WORKER] ${signal}, останавливаемся…`);
    clearInterval(cleanup);
    await scheduler.stop();
    await sender.stop();
    await require('./src/services/analytics').analytics().flush(); // дослать события Amplitude (GDD §12.2)
    await database.close();
    process.exit(0);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[WORKER] Не удалось запустить:', err);
  process.exit(1);
});
