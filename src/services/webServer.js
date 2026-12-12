'use strict';

const path = require('path');
const fs = require('fs');
const express = require('express');
const database = require('./database');
const { createApiRouter } = require('../web/routes');
const { createHouseEvents } = require('../web/houseEvents');

// Heroku web-дино обязан слушать $PORT. Здесь: healthcheck, API сайта (/api/*), SSE и статика
// собранного фронта web/dist (GDD §13.8); позже — вебхуки платежей, админка.

const DIST = path.join(__dirname, '..', '..', 'web', 'dist');

/** Собрать приложение без listen — для тестов (supertest). */
function createApp({ db = database, houseEvents = createHouseEvents({ database: db }), distDir = DIST, heartbeatMs } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (req, res) => res.json({ ok: true }));
  app.use('/api', createApiRouter({ database: db, houseEvents, heartbeatMs }));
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

function startWebServer() {
  const houseEvents = createHouseEvents({ database });
  const app = createApp({ houseEvents });
  if (database.isEnabled()) {
    houseEvents.start().then(() => console.log('[WEB] LISTEN house_events'));
  }
  const port = process.env.PORT || 3000;
  const server = app.listen(port, () => console.log(`[WEB] Слушаем порт ${port}`));
  server.houseEvents = houseEvents;
  return server;
}

module.exports = { startWebServer, createApp };
