'use strict';

require('dotenv').config();

const { Bot } = require('grammy');
const { run, sequentialize } = require('@grammyjs/runner');
const { autoRetry } = require('@grammyjs/auto-retry');
const { apiThrottler } = require('@grammyjs/transformer-throttler');

const database = require('./src/services/database');
const { startWebServer } = require('./src/services/webServer');
const { localeMiddleware } = require('./src/locales');
const { slimeTagMiddleware } = require('./src/middlewares/slime-tag');
const { accessibleMiddleware } = require('./src/middlewares/accessible');
const { lastActiveMiddleware } = require('./src/middlewares/lastActive');
const { tutorialMiddleware } = require('./src/middlewares/tutorial');
const { registerSlimeHandlers } = require('./src/handlers/slime-handlers');
const { createMovementService } = require('./src/services/movementService');
const { createActivityService } = require('./src/services/activityService');
const { registerLifeHandlers } = require('./src/handlers/life-handlers');
const { registerAdminHandlers } = require('./src/handlers/admin-handlers');
const { createCombatService } = require('./src/services/combatService');
const { createAfkService } = require('./src/services/afkService');
const { manualTakeover } = require('./src/handlers/manual-takeover');
const { registerFallbackHandlers } = require('./src/handlers/fallback-handlers');
const { registerAfkHandlers } = require('./src/handlers/afk-handlers');
const { createDigestService } = require('./src/services/digestService');
const { registerNotifyHandlers } = require('./src/handlers/notify-handlers');
const { registerGuideHandlers } = require('./src/handlers/guide-handlers');
const { createInspirationService } = require('./src/services/inspirationService');
const { registerInspirationHandlers } = require('./src/handlers/inspiration-handlers');
const { createTradeService } = require('./src/services/tradeService');
const { registerTradeHandlers } = require('./src/handlers/trade-handlers');
const { registerLandHandlers } = require('./src/handlers/land-handlers');
const { registerRoadHandlers } = require('./src/handlers/road-handlers');
const { registerBuildingHandlers } = require('./src/handlers/building-handlers');
const { registerJobHandlers } = require('./src/handlers/job-handlers');
const { registerHoldingsHandlers } = require('./src/handlers/holdings-handlers');
const { syncBotProfile } = require('./src/services/botProfile');
const { registerMarketHandlers } = require('./src/handlers/market-handlers');
const { registerBookHandlers } = require('./src/handlers/book-handlers');
const { registerQuestHandlers } = require('./src/handlers/quest-handlers');
const { createPvpService } = require('./src/services/pvpService');
const { registerPvpHandlers } = require('./src/handlers/pvp-handlers');
const { registerRealmHandlers } = require('./src/handlers/realm-handlers');
const { registerDecreeHandlers } = require('./src/handlers/decree-handlers');
const { registerBellHandlers } = require('./src/handlers/bell-handlers');
const { registerAuctionHandlers } = require('./src/handlers/auction-handlers');
const { registerWarHandlers } = require('./src/handlers/war-handlers');
const { registerPartyHandlers } = require('./src/handlers/party-handlers');
const { systemClock } = require('./src/sim/clock');
const { photoMessageMiddleware } = require('./src/middlewares/photoMessage');
const { privateTextMiddleware } = require('./src/middlewares/privateText');
const { createMapPhotoService } = require('./src/services/mapPhotoService');
const { createBiomeMapService } = require('./src/services/biomeMapService');

if (!process.env.BOT_TOKEN) {
  console.error('[BOOT] BOT_TOKEN не задан — см. .env.example');
  process.exit(1);
}

const bot = new Bot(process.env.BOT_TOKEN);

// Порядок как в Farm-tg: autoRetry снаружи троттлера.
bot.api.config.use(apiThrottler());
bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 30 }));

// Апдейты одного чата обрабатываются строго по очереди.
bot.use(sequentialize((ctx) => ctx.chat?.id.toString()));
bot.use(localeMiddleware);
// Текст из групп (не команды) — мимо обработчиков: ожидание ввода только из лички.
bot.use(privateTextMiddleware);
// Режим для незрячих (GDD §8.4): ctx.accessible из настройки игрока.
bot.use(accessibleMiddleware({ database }));
// Активность игрока (DAU, удержание): только его собственные апдейты.
bot.use(lastActiveMiddleware({ database }));
// Путь новичка (GDD §9.4): ctx.unlocked, видимые разделы меню; скрытые кнопки — «пока рано».
bot.use(tutorialMiddleware({ database }));
// Карта — фото с подписью: переходы с неё на текстовые экраны (GDD §15.5).
bot.use(photoMessageMiddleware);
// Кнопка уведомления помнит слайма (GDD §8.6): «…@id» — выбрать его, дальше обычные обработчики.
bot.use(slimeTagMiddleware({ database }));

const movement = createMovementService({ database, clock: systemClock });
const activity = createActivityService({ database, clock: systemClock });
const combat = createCombatService({ database, clock: systemClock });
const afk = createAfkService({ database, clock: systemClock, movement, activity, combat });
// Ручное действие выключает АФК — до обработчиков кнопок.
bot.use(manualTakeover({ database, afk }));
const mapPhoto = createMapPhotoService();
const biomePhoto = createBiomeMapService();
const screen = registerSlimeHandlers(bot, { database, movement, activity, mapPhoto, biomePhoto });
registerLifeHandlers(bot, { database, activity, movement, combat, ...screen });
registerAfkHandlers(bot, { database, afk, ...screen });
const digest = createDigestService({ database, clock: systemClock });
registerNotifyHandlers(bot, { database, digest });
registerGuideHandlers(bot);
const inspiration = createInspirationService({ database, clock: systemClock });
registerInspirationHandlers(bot, { database, inspiration, ...screen });
const trade = createTradeService({ database, clock: systemClock });
registerTradeHandlers(bot, { database, trade, ...screen });
registerLandHandlers(bot, { database, activity, ...screen });
registerRoadHandlers(bot, { database, activity, ...screen });
registerBuildingHandlers(bot, { database, activity, ...screen });
registerJobHandlers(bot, { database, activity, ...screen });
registerHoldingsHandlers(bot, { database, ...screen });
registerMarketHandlers(bot, { database, ...screen });
registerBookHandlers(bot, { database, activity, ...screen });
registerQuestHandlers(bot, { database, ...screen });
registerRealmHandlers(bot, { database, ...screen });
registerDecreeHandlers(bot, { database, ...screen });
registerBellHandlers(bot, { database, afk });
registerAuctionHandlers(bot, { database });
const pvp = createPvpService({ database, clock: systemClock, activity, combat });
registerPvpHandlers(bot, { database, activity, pvp, ...screen });
registerWarHandlers(bot, { database, activity, ...screen });
registerPartyHandlers(bot, { database, pvp, ...screen });
registerAdminHandlers(bot, { database, combat, digest, afk, movement, activity });
// Последним: непонятный текст — подсказка, а не тишина.
registerFallbackHandlers(bot);

bot.catch((err) => {
  console.error('[BOT] Необработанная ошибка:', err.error);
});

async function main() {
  await database.init();
  // Действия и карты сайта — те же сервисы и кеши, что у бота.
  startWebServer({ services: { activity, movement, afk, inspiration, trade, pvp, combat, digest }, maps: { photo: mapPhoto, biome: biomePhoto, renderer: require('./src/services/mapRenderer') } });
  const runner = run(bot);
  console.log('[BOOT] Бот запущен');
  // Описание бота — из локалей; ошибка Telegram не мешает работе (GDD §9.0).
  syncBotProfile(bot.api)
    .then((n) => { if (n) console.log(`[BOOT] Описание бота обновлено: ${n}`); })
    .catch((err) => console.error('[BOOT] Не удалось обновить описание бота:', err.message));

  const shutdown = async (signal) => {
    console.log(`[BOOT] ${signal}, останавливаемся…`);
    if (runner.isRunning()) await runner.stop();
    await require('./src/services/analytics').analytics().flush(); // дослать события Amplitude (GDD §12.2)
    await database.close();
    process.exit(0);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[BOOT] Не удалось запустить бота:', err);
  process.exit(1);
});
