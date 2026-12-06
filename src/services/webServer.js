'use strict';

const express = require('express');

// Heroku web-дино обязан слушать $PORT. Пока здесь только healthcheck;
// позже — вебхуки платежей, админка, лендинг.
function startWebServer() {
  const app = express();
  app.get('/health', (req, res) => res.json({ ok: true }));
  const port = process.env.PORT || 3000;
  return app.listen(port, () => console.log(`[WEB] Слушаем порт ${port}`));
}

module.exports = { startWebServer };
