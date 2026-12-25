'use strict';

const express = require('express');
const { analytics } = require('../services/analytics');
const { EVENTS, PLATFORMS } = require('../constants/analytics');
const players = require('../repositories/players');
const { ensurePlayer } = require('../services/playerService');
const { SUPPORTED_LANGUAGES, normalizeLanguage } = require('../locales');
const { verifyWidgetData } = require('./telegramAuth');
const session = require('./session');
const { slimeView } = require('../views/slimeView');
const { workView } = require('../views/workView');
const { itemsView } = require('../views/itemsView');
const { mapView, imageSignature } = require('../views/mapView');
const { biomeView, guestBiomeView } = require('../views/biomeView');
const { afkView } = require('../views/afkView');
const { houseView, buildingView } = require('../views/houseView');
const { tradeView } = require('../views/tradeView');
const { realmView } = require('../views/realmView');
const { unlockedFor } = require('../views/common');
const politics = require('../services/politicsService');
const realmRepo = require('../repositories/realm');
const { profileView } = require('../views/profileView');
const { guideView } = require('../views/guideView');
const { feedView } = require('../views/feedView');
const { worldChunk, pathPreview } = require('../views/worldView');
const { hudView } = require('../views/hudView');
const { buildView } = require('../views/buildView');
const { spriteHandler } = require('./sprites');
const { ActionError } = require('./actions');
const { parseSpriteQuery } = require('../services/mapSprites');
const { MAP_RENDER, MAP_VIEWS } = require('../constants/map-render');

const SPRITE_CACHE_LIMIT = 400;
const compression = require('compression');

// API сайта (GDD §13.8). JSON без текста: ключи локалей переводит клиент.

const SSE_HEARTBEAT_MS = 25000;
const LOCALES = {};
for (const lang of SUPPORTED_LANGUAGES) LOCALES[lang] = require(`../locales/${lang}.json`);
// Версия локалей — хэш их содержимого: клиент просит /api/locale/ru?v=<версия> (версию берёт из
// /api/config), и новые ключи видны сразу после деплоя, а неизменная локаль кэшируется надолго.
const LOCALE_VERSION = require('crypto').createHash('sha1').update(JSON.stringify(LOCALES)).digest('hex').slice(0, 12);

/** Имя бота для виджета входа: BOT_USERNAME из окружения, иначе getMe по токену (один раз). */
function botUsernameResolver({ fetchImpl = globalThis.fetch } = {}) {
  let cached = process.env.BOT_USERNAME || null;
  return async () => {
    if (cached) return cached;
    if (!process.env.BOT_TOKEN || !fetchImpl) return null;
    try {
      const res = await fetchImpl(`https://api.telegram.org/bot${process.env.BOT_TOKEN}/getMe`);
      const json = await res.json();
      cached = json?.result?.username || null;
    } catch (err) {
      console.error('[WEB] getMe не удался:', err.message);
    }
    return cached;
  };
}

/** Игрок сессии: пользователь, род, выбранный слайм. null — сессии нет или игрока нет в базе. */
async function loadMe(database, userId) {
  const user = await players.getUser(database, userId);
  if (!user) return null;
  const house = await players.getHouseByUser(database, userId);
  if (!house) return null;
  const slimes = await players.listSlimesOfHouse(database, house.id);
  const slime = slimes.find((s) => s.id === user.selected_slime_id) || slimes[0] || null;
  return { user, house, slime };
}

function meJson({ user, house, slime }) {
  return {
    user: { id: Number(user.user_id), firstName: user.first_name, username: user.username },
    lang: SUPPORTED_LANGUAGES.includes(user.language) ? user.language : normalizeLanguage(user.language),
    house: { id: house.id, name: house.name },
    slime: slime ? { id: slime.id, name: slime.name, emoji: slime.emoji || null } : null,
    accessible: Boolean(user.accessible) // режим для незрячих (GDD §8.4): карта — текстом
  };
}

/** Вход: игрок есть — не трогаем язык и имя из бота без нужды (upsertUser их перезаписывает). */
async function loginAs(database, { id, firstName, username, acceptLanguage }) {
  const existing = await players.getUser(database, id);
  const language = existing ? existing.language : normalizeLanguage(String(acceptLanguage || '').split(',')[0]);
  return ensurePlayer(database, {
    userId: id, username: username ?? existing?.username ?? null, firstName: firstName ?? existing?.first_name ?? null, language, platform: PLATFORMS.web
  });
}

function createApiRouter({ database, houseEvents, actions, maps = null, inspiration = null, trade = null, pvp = null, heartbeatMs = SSE_HEARTBEAT_MS, botUsername = botUsernameResolver() }) {
  const api = express.Router();
  api.use(express.json({ limit: '64kb' }));
  api.use(session.sessionMiddleware);

  const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

  // Обход каталога ассетов — не на каждый запрос: версия держится минуту.
  let spritesVer = { at: 0, v: null };
  const assetsVersion = () => {
    if (Date.now() - spritesVer.at > 60000) spritesVer = { at: Date.now(), v: require('../services/mapRenderer').assetsVersion() };
    return spritesVer.v;
  };

  api.get('/config', wrap(async (req, res) => {
    res.json({ botUsername: await botUsername(), devLogin: Boolean(devLoginId()), localeVersion: LOCALE_VERSION, spritesVersion: assetsVersion() });
  }));

  api.post('/auth/telegram', wrap(async (req, res) => {
    const check = verifyWidgetData(req.body, process.env.BOT_TOKEN);
    if (!check.ok) return res.status(401).json({ error: check.reason });
    const login = await loginAs(database, { ...check.user, acceptLanguage: req.headers['accept-language'] });
    analytics().track(check.user.id, EVENTS.webLogin, { new_player: Boolean(login.created), lang: login.user.language }); // GDD §12.2
    session.setSessionCookie(res, check.user.id);
    const me = await loadMe(database, check.user.id);
    return res.json(meJson(me));
  }));

  // Вход без Telegram для локальной разработки: WEB_DEV_LOGIN_ID=<telegram id>, не в production.
  api.post('/auth/dev', wrap(async (req, res) => {
    const id = devLoginId();
    if (!id) return res.status(404).json({ error: 'not_found' });
    await loginAs(database, { id, firstName: (await players.getUser(database, id)) ? null : 'Dev', username: null, acceptLanguage: req.headers['accept-language'] });
    session.setSessionCookie(res, id);
    return res.json(meJson(await loadMe(database, id)));
  }));

  api.post('/auth/logout', (req, res) => {
    session.clearSessionCookie(res);
    res.json({ ok: true });
  });

  // Локаль ~1 МБ: сжимаем только её (роутер Heroku не сжимает; SSE сжимать нельзя).
  api.get('/locale/:lang', compression(), (req, res) => {
    const dict = LOCALES[req.params.lang];
    if (!dict) return res.status(404).json({ error: 'not_found' });
    // С текущей версией в адресе — кэш на год; без неё или со старой — каждый раз проверка (ETag → 304).
    res.set('Cache-Control', req.query.v === LOCALE_VERSION ? 'public, max-age=31536000, immutable' : 'no-cache');
    return res.json(dict);
  });

  // Гость (GDD §1.5, §13.8): карта биома со странами, без метки и рода — лендинг для новых игроков.
  api.get('/guest/biome', wrap(async (req, res) => {
    const view = await guestBiomeView(database, { biome: maps?.biome, lang: LOCALES[req.query.lang] ? req.query.lang : 'ru' });
    return res.json(view);
  }));
  api.get('/guest/biome/image', wrap(async (req, res) => {
    const lang = LOCALES[req.query.lang] ? req.query.lang : 'ru';
    const drawn = maps?.biome ? await maps.biome.renderGuest(database, lang) : null;
    if (!drawn) return res.status(404).json({ error: 'no_image' });
    return sendImage(req, res, drawn.buffer, drawn.signature);
  }));

  // Спрайты карты (общие ассеты, без входа): уменьшенные PNG из src/images/map; версия — для кэша.
  api.get('/sprite/*.png', spriteHandler(assetsVersion));

  // Картинки погоды для живой карты (тучи, туман — docs/art): статикой из папки ассетов карты, без
  // входа; с ?v=<версия ассетов> — кеш на год.
  api.use('/map/assets', express.static(MAP_RENDER.assetsDir, {
    index: false, dotfiles: 'deny',
    setHeaders: (res) => {
      const version = maps?.photo?.assetsVersion ? maps.photo.assetsVersion() : null;
      res.set('Cache-Control', version && res.req.query.v === version ? 'public, max-age=31536000, immutable' : 'public, max-age=300');
    }
  }));
  api.use('/map/assets', (req, res) => res.status(404).json({ error: 'not_found' }));
  // Спрайт объекта сцены для живой карты (docs/tech/web-client.md §3.5): адрес целиком описывает,
  // что рисовать (mapSprites), — без входа: это арт, не данные игрока. С ?v=<версия ассетов> — кеш на год.
  const sprites = new Map();   // ключ запроса → PNG; LRU по порядку вставки
  api.get('/map/sprite', wrap(async (req, res) => {
    const parsed = parseSpriteQuery(req.query);
    if (!parsed) return res.status(400).json({ error: 'bad_sprite' });
    if (!maps?.renderer?.isAvailable() || !maps.renderer.renderObjectSprite) return res.status(404).json({ error: 'no_image' });
    let buffer = sprites.get(parsed.key);
    if (buffer) sprites.delete(parsed.key);
    else buffer = maps.renderer.renderObjectSprite(parsed.spec, parsed.part);
    if (!buffer) return res.status(404).json({ error: 'no_image' });
    sprites.set(parsed.key, buffer);
    while (sprites.size > SPRITE_CACHE_LIMIT) sprites.delete(sprites.keys().next().value);
    const version = maps.photo?.assetsVersion ? maps.photo.assetsVersion() : null;
    res.set('Cache-Control', version && req.query.v === version ? 'public, max-age=31536000, immutable' : 'public, max-age=300');
    res.type('image/png');
    return res.send(buffer);
  }));
  api.use(session.requireUser);

  api.get('/me', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    return res.json(meJson(me));
  }));

  api.get('/slime/:id?', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    const view = await slimeView(database, me, req.params.id ?? me.slime?.id);
    if (!view) return res.status(404).json({ error: 'not_found' });
    return res.json(view);
  }));

  // Read-модели экранов 🔨 Дела и 🎒 Вещи (этап 2): числа, ключи и список действий.
  const screen = (view) => wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    const data = await view(database, me, req.params.id ?? me.slime?.id);
    if (!data) return res.status(404).json({ error: 'not_found' });
    return res.json(data);
  });
  api.get('/work/:id?', screen(workView));
  api.get('/items/:id?', screen(itemsView));
  api.get('/afk/:id?', screen(afkView));

  // 👪 Род (этап 5): слаймы и имя рода, владения, земля клетки; карточка постройки — отдельно
  // (раньше /house/:id?, иначе «building» разобрался бы как :id).
  api.get('/house/building/:bid', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    const data = await buildingView(database, me, req.query.slime ?? me.slime?.id, Number(req.params.bid));
    if (!data) return res.status(404).json({ error: 'not_found' });
    return res.json(data);
  }));
  // 💰 Торг и 🏳 Страна (этап 6).
  api.get('/trade/:id?', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    const data = await tradeView(database, me, req.params.id ?? me.slime?.id, { trade });
    if (!data) return res.status(404).json({ error: 'not_found' });
    return res.json(data);
  }));
  api.get('/realm/:id?', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    const data = await realmView(database, me, req.params.id ?? me.slime?.id, { pvp });
    if (!data) return res.status(404).json({ error: 'not_found' });
    return res.json(data);
  }));
  // Карточки рода и страны, рейтинги (GDD §3.8.6) — те же данные, что у бота.
  const politicsRoute = (load) => wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me?.house) return res.status(401).json({ error: 'unauthorized' });
    if (!unlockedFor(me.user)('realm')) return res.status(403).json({ error: 'locked' });
    const data = await load(me.house.id, req);
    if (!data) return res.status(404).json({ error: 'not_found' });
    return res.json(data);
  });
  api.get('/politics/ratings', politicsRoute((house) => politics.ratings(database, house)));
  api.get('/politics/house/:hid(\\d+)', politicsRoute((house, req) => politics.houseCard(database, house, Number(req.params.hid))));
  api.get('/politics/country/:hid(\\d+)', politicsRoute((house, req) => politics.countryCard(database, house, Number(req.params.hid))));
  api.get('/politics/find', politicsRoute(async (house, req) => {
    const id = await realmRepo.houseByLabel(database, String(req.query.name ?? ''));
    return id && { id: Number(id) };
  }));
  // Этап 7: остальное экрана 🟢 (путь новичка, книги, вдохновение, уведомления), справочник, лента.
  api.get('/profile/:id?', screen(profileView));
  api.get('/guide', (req, res) => {
    const lang = LOCALES[req.query.lang] ? req.query.lang : 'ru';
    res.set('Cache-Control', 'private, max-age=3600');
    res.json({ lang, sections: guideView(lang) });
  });
  // Верхняя полоса сайта v2: род, монеты, вдохновение, слаймы, сезон.
  api.get('/hud', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    return res.json(await hudView(database, me));
  }));
  // Карта мира v2 (docs/tech/web-client-v2.md §6): кусок вокруг (q, r) с туманом войны (GDD §15.6).
  api.get('/world/chunk', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    const q = Number(req.query.q ?? me.slime?.q);
    const r = Number(req.query.r ?? me.slime?.r);
    if (!Number.isInteger(q) || !Number.isInteger(r)) return res.status(400).json({ error: 'bad_request' });
    return res.json(await worldChunk(database, me, { q, r, radius: req.query.radius, slimeId: req.query.slime ?? null }));
  }));
  // Режим стройки (этап D): каталог видов и клетки вокруг (q, r), где вид можно заложить.
  api.get('/world/build', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    const kind = req.query.kind ? String(req.query.kind) : null;
    if (kind && !/^[a-z_]{1,40}$/.test(kind)) return res.status(400).json({ error: 'bad_request' });
    const data = await buildView(database, me, { slimeId: req.query.slime ?? me.slime?.id, kind, q: req.query.q, r: req.query.r });
    if (!data) return res.status(404).json({ error: 'not_found' });
    return res.json(data);
  }));
  // Путь до клетки до «Идти» (клик по карте): шаги, время, клетки — для пунктира.
  api.get('/world/path', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    const { resolveSlime } = require('../views/common');
    const { slime } = await resolveSlime(database, me, req.query.slime ?? me.slime?.id);
    const q = Number(req.query.q);
    const r = Number(req.query.r);
    if (!slime || !Number.isInteger(q) || !Number.isInteger(r)) return res.status(400).json({ error: 'bad_request' });
    return res.json({ slimeId: slime.id, to: { q, r }, path: await pathPreview(database, slime, { q, r }) });
  }));
  api.get('/feed', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    return res.json(await feedView(database, me.user, { lang: LOCALES[req.query.lang] ? req.query.lang : null, limit: req.query.limit }));
  }));
  api.get('/house/:id?', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    const data = await houseView(database, me, req.params.id ?? me.slime?.id, { inspiration });
    if (!data) return res.status(404).json({ error: 'not_found' });
    return res.json(data);
  }));

  // 🗺 Карта (этап 3): геометрия сцены и действия — JSON; картинка — JPEG тем же рендерером, что у
  // бота (?v=подпись сцены — кеш на год, иначе no-cache и ETag).
  const langOf = (req, me) => (LOCALES[req.query.lang] ? req.query.lang : meJson(me).lang);
  // Картинка биома — раньше JSON-маршрута: иначе «image» разобрался бы как :id.
  api.get('/map/biome/image/:id?', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    const { resolveSlime } = require('../views/common');
    const { slime } = await resolveSlime(database, me, req.params.id ?? me.slime?.id);
    const drawn = slime && maps?.biome ? await maps.biome.render(database, slime, langOf(req, me)) : null;
    if (!drawn?.buffer) return res.status(404).json({ error: 'no_image' });
    return sendImage(req, res, drawn.buffer, drawn.signature);
  }));
  api.get('/map/biome/:id?', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    const view = await biomeView(database, me, req.params.id ?? me.slime?.id, { biome: maps?.biome, lang: langOf(req, me) });
    if (!view) return res.status(404).json({ error: 'not_found' });
    return res.json(view);
  }));
  // Картинка окрестности: целиком (как в боте) или слой живой карты — ?layer=ground (земля, JPEG)
  // или top (поверх объектов, PNG). Подпись — сцена, язык и слой.
  api.get('/map/image/:id?', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    const layer = req.query.layer == null ? 'all' : String(req.query.layer);
    if (!['all', 'ground', 'top'].includes(layer)) return res.status(400).json({ error: 'bad_layer' });
    const { resolveSlime } = require('../views/common');
    const { slime } = await resolveSlime(database, me, req.params.id ?? me.slime?.id);
    if (!slime || !maps?.photo || !maps.renderer?.isAvailable()) return res.status(404).json({ error: 'no_image' });
    const lang = langOf(req, me);
    const view = viewOf(req);
    const scene = view ? await maps.photo.sceneFor(database, slime, lang, MAP_VIEWS[view]) : await maps.photo.sceneFor(database, slime, lang);
    const buffer = layer === 'all' ? maps.renderer.renderMapScene(scene) : maps.renderer.renderMapScene(scene, { layer });
    if (!buffer) return res.status(404).json({ error: 'no_image' });
    // ?v= — подпись сцены (scene.signature); ETag различает слои одной сцены.
    const signature = imageSignature(scene, lang);
    return sendImage(req, res, buffer, signature, { etag: layer === 'all' ? signature : `${signature}-${layer}`, type: layer === 'top' ? 'image/png' : 'image/jpeg' });
  }));
  api.get('/map/:id?', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    const view = await mapView(database, me, req.params.id ?? me.slime?.id, { lang: langOf(req, me), mapPhoto: maps?.photo, view: viewOf(req) });
    if (!view) return res.status(404).json({ error: 'not_found' });
    return res.json(view);
  }));

  // Действие игрока: один вызов сервиса; ошибка сервиса — 409 { error: код, ...подробности }.
  api.post('/action/:name', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    if (!actions) return res.status(503).json({ error: 'no_actions' });
    try {
      const out = await actions.perform(req.params.name, me, req.body || {});
      analytics().track(me.user.user_id, EVENTS.webAction, { action: req.params.name, ok: true }); // GDD §12.2
      return res.json(out);
    } catch (err) {
      if (!(err instanceof ActionError)) throw err;
      analytics().track(me.user.user_id, EVENTS.webAction, { action: req.params.name, ok: false, error: err.code });
      return res.status(err.status).json({ error: err.code, ...(err.key ? { key: err.key } : {}), ...err.details });
    }
  }));

  // SSE: события своего рода. Клиент перечитывает read-модели по событию (EventSource переподключается сам).
  api.get('/events', wrap(async (req, res) => {
    const me = await loadMe(database, req.userId);
    if (!me) return res.status(401).json({ error: 'unauthorized' });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(`retry: 3000\nevent: hello\ndata: ${JSON.stringify({ houseId: me.house.id })}\n\n`);
    const unsubscribe = houseEvents.subscribe(me.house.id, (event) => {
      res.write(`event: house\ndata: ${JSON.stringify(event)}\n\n`);
    });
    const heartbeat = setInterval(() => res.write(': ping\n\n'), heartbeatMs);
    req.on('close', () => { clearInterval(heartbeat); unsubscribe(); });
  }));

  api.use((req, res) => res.status(404).json({ error: 'not_found' }));
  // eslint-disable-next-line no-unused-vars
  api.use((err, req, res, next) => {
    console.error('[WEB] API:', err);
    res.status(500).json({ error: 'internal' });
  });
  return api;
}

/** JPEG карты: ETag по подписи; с ?v=<подпись> — кеш на год, иначе no-cache (304 при совпадении ETag). */
/** Вид сцены карты из ?view=: 'wide' — живая карта сайта под камеру; иначе — сцена бота (null). */
function viewOf(req) {
  return req.query.view === 'wide' ? 'wide' : null;
}

function sendImage(req, res, buffer, signature, { etag: tag = signature, type = 'image/jpeg' } = {}) {
  const etag = `"${tag}"`;
  res.set('ETag', etag);
  res.set('Cache-Control', req.query.v === signature ? 'private, max-age=31536000, immutable' : 'private, no-cache');
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  res.type(type);
  return res.send(buffer);
}

function devLoginId() {
  if (process.env.NODE_ENV === 'production') return null;
  const id = Number(process.env.WEB_DEV_LOGIN_ID);
  return Number.isInteger(id) && id > 0 ? id : null;
}

module.exports = { createApiRouter, loadMe, meJson, SSE_HEARTBEAT_MS, LOCALE_VERSION };
