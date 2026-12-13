# Локальный запуск: бот, воркер, сайт

Памятка для агента, который собирает и запускает проект локально. Всё — из корня репозитория
(в worktree — из его корня, не из основного checkout). Node 22, локальный PostgreSQL.

## 1. Один раз: окружение и база

```bash
cp .env.example .env
```

Минимум в `.env`:

| Переменная | Значение для локалки |
|---|---|
| `DATABASE_URL` | `postgres://localhost:5432/gloopabot` |
| `DATABASE_SSL` | `false` |
| `BOT_TOKEN` | токен **тестового** бота от @BotFather (боевой токен локально не использовать) |
| `BOT_ENV` | `test` (летопись мира не публикуется) |
| `INSPIRATION_MODE` | `test` (вдохновение у всех бесплатно, покупка Stars выключена) |
| `WEB_SESSION_SECRET` | любая длинная строка, например `openssl rand -hex 32` |
| `WEB_DEV_LOGIN_ID` | Telegram id игрока, за которого входить на сайт без виджета |
| `BOT_USERNAME` | имя тестового бота без `@` (иначе бот спросит `getMe` по токену) |
| `DATABASE_URL_TEST` | `postgres://localhost:5432/gloopabot_test` — только для `npm test` |
| `SIM_TIME_SCALE` | пусто; `60` — минута игры за секунду, удобно для проверки занятий |

База и мир (если база пустая):

```bash
createdb gloopabot
```

```bash
npm run migrate
```

```bash
npm run world:generate
```

`world:generate` отказывается работать, если в базе уже есть слаймы — это защита данных, не ошибка.

## 2. Бот

Бот — это один процесс `index.js`: Telegram-поллинг **и** Express с API сайта на `PORT`
(по умолчанию 3000). Воркер — отдельный процесс: планировщик событий и отправка уведомлений.
Без воркера занятия не заканчиваются, сводки и бои по таймеру не идут.

```bash
npm run dev
```

```bash
npm run dev:worker
```

(`nodemon`, перезапуск при правках; в проде — `npm start` и `npm run worker`.)

**Один токен — один поллинг.** Второй процесс `index.js` с тем же `BOT_TOKEN` получит от Telegram
409 Conflict. Перед запуском убедись, что бот с этим токеном нигде не запущен (другая сессия,
другой worktree):

```bash
pgrep -fl "node.*index.js"
```

## 3. Сайт

Фронт лежит в `web/` (React + Vite + TypeScript). Два режима.

**Собранный сайт из бота.** Express бота раздаёт `web/dist`; без сборки на `/` будет 503
«Сайт не собран».

```bash
npm run web:build
```

Открыть `http://localhost:3000`, нажать «Войти как разработчик» (работает только при заданном
`WEB_DEV_LOGIN_ID` и не в production; виджет «Войти с Telegram» на localhost не работает —
Telegram требует домен из BotFather `/setdomain`).

**Dev-сервер Vite с горячей перезагрузкой.** Vite на `http://localhost:5173`, запросы `/api`
проксируются на `localhost:3000`, поэтому бот (или сайт без бота, см. ниже) должен быть запущен.

```bash
npm run web:dev
```

## 4. Сайт без Telegram-поллинга

Когда нужен только сайт (бот с этим токеном уже запущен в другом месте, или токена нет),
поднимается один Express без поллинга. Для этого есть `startWebServer` из
`src/services/webServer.js`; скрипт держать вне репозитория (например, в scratchpad агента):

```js
// web-only.js — только сайт на локальной БД, порт 3100
process.env.DATABASE_URL = 'postgres://localhost:5432/gloopabot';
process.env.DATABASE_SSL = 'false';
process.env.WEB_SESSION_SECRET = 'dev-secret-local';
process.env.WEB_DEV_LOGIN_ID = '<telegram id>';
process.env.BOT_USERNAME = 'gloopabot_dev';
process.env.PORT = '3100';
process.env.INSPIRATION_MODE = 'test';
const path = '<абсолютный путь к корню репозитория>';
process.chdir(path);
const database = require(`${path}/src/services/database`);
const { startWebServer } = require(`${path}/src/services/webServer`);
database.init().then(() => startWebServer());
```

```bash
node /путь/к/web-only.js
```

Сайт — `http://localhost:3100` (нужен `npm run web:build`, иначе только `/api/*`).
`startWebServer` сам создаёт сервисы на системных часах (`defaultServices`), поэтому действия
с сайта работают, но без воркера занятия не завершатся. Остановить:

```bash
pkill -f web-only.js
```

## 5. Проверки перед коммитом

```bash
npm test
```

(интеграционные тесты идут только при заданном `DATABASE_URL_TEST`; база тестов **очищается**)

```bash
npm run web:test
```

```bash
npm run lint:bugs
```

```bash
npm run web:build
```

## 6. Типичные беды

- `409 Conflict` от Telegram — второй поллинг с тем же токеном. Найти и остановить лишний процесс.
- Сайт показывает голые ключи `web.*` — старая локаль в кэше браузера; после правок локалей
  перезапустить сервер (версия локали в адресе меняется сама) и обновить страницу.
- `/` отдаёт 503 — не собран `web/dist`: `npm run web:build`.
- Карта без картинки («на сервере нет canvas») — не установился нативный `canvas`; API и
  остальной сайт работают, картинка окрестности — нет.
- Порт занят — `lsof -i :3000` (или `:3100`), остановить только свой процесс.
- Данные реальных игроков локально менять нельзя: проверки на сайте делать своим dev-игроком
  (`WEB_DEV_LOGIN_ID`) или в тестовой базе.
