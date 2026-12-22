'use strict';

const path = require('path');
const fs = require('fs');
const express = require('express');
const database = require('./database');
const { createApiRouter } = require('../web/routes');
const { createHouseEvents } = require('../web/houseEvents');
const { createActions } = require('../web/actions');
const { systemClock } = require('../sim/clock');
const { createSiteStatic } = require('./siteStatic');

// Heroku web-дино обязан слушать $PORT. Здесь: healthcheck, API сайта (/api/*), SSE и статика
// собранного фронта web/dist (GDD §13.8); позже — вебхуки платежей, админка.

const DIST = path.join(__dirname, '..', '..', 'web', 'dist');

/**
 * Сервисы действий сайта: те же, что у бота (index.js передаёт свои), иначе — свои на системных часах.
 * @returns {{ activity, movement, afk, inspiration, trade, pvp, combat, digest }}
 */
function defaultServices(db, clock = systemClock) {
  const { createMovementService } = require('./movementService');
  const { createActivityService } = require('./activityService');
  const { createCombatService } = require('./combatService');
  const { createAfkService } = require('./afkService');
  const { createInspirationService } = require('./inspirationService');
  const { createTradeService } = require('./tradeService');
  const { createPvpService } = require('./pvpService');
  const { createDigestService } = require('./digestService');
  const movement = createMovementService({ database: db, clock });
  const activity = createActivityService({ database: db, clock });
  const combat = createCombatService({ database: db, clock });
  return {
    activity, movement, afk: createAfkService({ database: db, clock, movement, activity, combat }), inspiration: createInspirationService({ database: db, clock }),
    trade: createTradeService({ database: db, clock }), pvp: createPvpService({ database: db, clock, activity, combat }),
    combat, digest: createDigestService({ database: db, clock })
  };
}

/** Карты сайта (GDD §15.5): сцена окрестности, карта биома, рендерер — те же, что у бота. */
function defaultMaps() {
  const { createMapPhotoService } = require('./mapPhotoService');
  const { createBiomeMapService } = require('./biomeMapService');
  const renderer = require('./mapRenderer');
  return { photo: createMapPhotoService(), biome: createBiomeMapService(), renderer };
}

/** Собрать приложение без listen — для тестов (supertest). services — { activity, movement, afk, inspiration, trade, pvp, combat, digest }; maps — { photo, biome, renderer } (null — без карт). */
function createApp({ db = database, houseEvents = createHouseEvents({ database: db }), distDir = DIST, heartbeatMs, services = defaultServices(db), maps, site = createSiteStatic() } = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Лендинг afkslime.com (site/dist) — только на хостах SITE_HOST; остальные хосты — клиент игры ниже.
  app.use(site.middleware);
  app.get('/health', (req, res) => res.json({ ok: true }));
  const actions = createActions({ database: db, ...services });
  app.use('/api', createApiRouter({ database: db, houseEvents, actions, maps: maps === undefined ? defaultMaps() : maps, inspiration: services.inspiration || null, trade: services.trade || null, pvp: services.pvp || null, heartbeatMs }));
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { index: false, maxAge: '1y', immutable: true, setHeaders: (res, file) => {
      if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    } }));
    // SPA: любой не-API путь — index.html, маршрут разбирает клиент.
    app.get('*', (req, res) => res.sendFile(path.join(distDir, 'index.html')));
  } else {
    app.get('/', (req, res) => res.status(503).type('text').send('Сайт не собран: npm run web:build'));
  }
  app.houseEvents = houseEvents;
  return app;
}

/** Новости лендинга без деплоя (siteNews.js): /novosti/, /en/news/, админка /novosti/admin/, API /api/site-news. */
function createSiteNews() {
  const { createNewsStore, createSiteNewsRouter } = require('./siteNews');
  const { DEFAULT_DIST } = require('./siteStatic');
  const news = createSiteNewsRouter({
    store: createNewsStore({ query: (text, params) => database.query(text, params), get pgAvailable() { return database.isEnabled(); } }, { autoSchema: false }),
    distDir: DEFAULT_DIST,
    siteUrl: 'https://afkslime.com',
    siteName: 'AFK Slime',
    langs: { ru: { base: '/novosti/', shell: '/novosti/shell/' }, en: { base: '/en/news/', shell: '/en/news/shell/' } },
    ui: {
      ru: { listTitle: 'Новости AFK Slime', pageTitle: 'Новости AFK Slime', listDescription: 'Новости AFK Slime — MMO-песочницы про слаймов в Telegram: обновления альфы, новые механики и события мира.' },
      en: { listTitle: 'AFK Slime news', pageTitle: 'AFK Slime news', listDescription: 'AFK Slime news: alpha updates, new mechanics and world events in the slime sandbox MMO on Telegram.' }
    }
  });
  console.log(`[WEB] Новости лендинга: ${news.enabled ? 'подключены' : 'нет оболочек в site/dist'}, публикация ${news.writable ? 'включена' : 'выключена (нет SITE_NEWS_TOKEN)'}`);
  return news;
}

function startWebServer({ services, maps } = {}) {
  const houseEvents = createHouseEvents({ database });
  const site = createSiteStatic({ news: createSiteNews().router });
  const app = createApp({ houseEvents, site, ...(services ? { services } : {}), ...(maps ? { maps } : {}) });
  if (database.isEnabled()) {
    houseEvents.start().then(() => console.log('[WEB] LISTEN house_events'));
  }
  const port = process.env.PORT || 3000;
  const server = app.listen(port, () => console.log(`[WEB] Слушаем порт ${port}`));
  console.log(site.enabled ? `[WEB] Лендинг site/dist на ${[...site.hosts].join(', ')}` : '[WEB] Лендинг не подключён: нет SITE_HOST или site/dist');
  server.houseEvents = houseEvents;
  return server;
}

module.exports = { startWebServer, createApp, defaultServices, defaultMaps };
