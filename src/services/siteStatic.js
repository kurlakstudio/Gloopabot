'use strict';

/**
 * siteStatic — лендинг afkslime.com (site/dist, Astro) на том же Express, что и сайт-клиент игры.
 *
 * Выбор по домену: запрос на хост из SITE_HOST (через запятую: «afkslime.com,www.afkslime.com»)
 * получает лендинг, любой другой хост (test.afkslime.com, localhost, *.herokuapp.com) — как раньше,
 * клиент игры web/dist. /api/* и /health проходят дальше на любом хосте.
 * Нет site/dist или SITE_HOST не задан — лендинг не подключается, клиент работает как раньше.
 *
 * Индексация: всё, что отдаётся НЕ на хостах SITE_HOST (клиент игры на test.afkslime.com, *.herokuapp.com,
 * localhost), получает `X-Robots-Tag: noindex, nofollow` — в поиске должен быть только лендинг. Без SITE_HOST
 * (например, тестовое приложение) noindex на всех хостах.
 *
 * Кэш: /_astro/* — файлы с хэшем в имени, навсегда; HTML и отчёты — с ревалидацией, чтобы новый
 * отчёт альфы был виден сразу после деплоя.
 */

const fs = require('fs');
const path = require('path');
const express = require('express');

const DEFAULT_DIST = path.join(__dirname, '..', '..', 'site', 'dist');

/** «Afkslime.com, www.afkslime.com» → Set{'afkslime.com','www.afkslime.com'} */
function parseHosts(value) {
  return new Set(String(value || '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean));
}

/**
 * @param {Object} [opts]
 * @param {string} [opts.distDir]
 * @param {string} [opts.hosts] — по умолчанию process.env.SITE_HOST
 * @param {Function} [opts.news] — роутер новостей (siteNews.js): на хосте лендинга идёт первым,
 *   в том числе для /api/site-news — раньше, чем /api уходит в API игры
 * @returns {{ enabled: boolean, hosts: Set<string>, middleware: Function }}
 */
function createSiteStatic({ distDir = DEFAULT_DIST, hosts = process.env.SITE_HOST, news = null } = {}) {
  const hostSet = parseHosts(hosts);
  const enabled = hostSet.size > 0 && fs.existsSync(path.join(distDir, 'index.html'));
  const isSiteHost = (req) => hostSet.has(String(req.hostname || '').toLowerCase());
  /** Не домен лендинга — не индексировать (клиент игры, служебные адреса). */
  function noindexOthers(req, res, next) {
    if (!isSiteHost(req)) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  }
  if (!enabled) return { enabled, hosts: hostSet, middleware: noindexOthers };

  const notFoundPage = path.join(distDir, '404.html');
  const serveStatic = express.static(distDir, {
    etag: true,
    setHeaders(res, filePath) {
      res.setHeader('Cache-Control', filePath.includes(`${path.sep}_astro${path.sep}`)
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=0, must-revalidate');
    }
  });

  function site(req, res, next) {
    if (req.path === '/health' || req.path.startsWith('/api/')) return next();
    serveStatic(req, res, () => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      if (fs.existsSync(notFoundPage)) return res.status(404).sendFile(notFoundPage);
      res.status(404).type('text').send('Not found');
    });
  }

  function middleware(req, res, next) {
    if (!isSiteHost(req)) return noindexOthers(req, res, next);
    if (!news) return site(req, res, next);
    news(req, res, (err) => (err ? next(err) : site(req, res, next)));
  }

  return { enabled, hosts: hostSet, middleware };
}

module.exports = { createSiteStatic, parseHosts, DEFAULT_DIST };
