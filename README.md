# Gloopabot

Игровой Telegram-бот. Сейчас идёт этап проектирования — см. [GDD](docs/gdd/README.md).

## Стек

Node.js 22 · [grammY](https://grammy.dev) (runner, auto-retry, throttler) · PostgreSQL (`pg`) ·
Express · node-cron · Amplitude · Jest · Heroku. Тот же, что у Farm-tg.

## Запуск локально

```bash
cp .env.example .env   # вписать BOT_TOKEN и DATABASE_URL
npm install
npm run migrate        # схема БД
npm run world:generate # сгенерировать Междуречье (один раз)
npm run dev            # бот
npm run dev:worker     # в соседнем терминале: планировщик событий и отправка сообщений
```

Для отладки задайте `SIM_TIME_SCALE=60` — минута игры пройдёт за секунду.
Интеграционные тесты запускаются при заданном `DATABASE_URL_TEST` (отдельная БД!).

## Веб-клиент

Сайт — второй клиент игры (GDD §13.8, план в [docs/tech/web-client.md](docs/tech/web-client.md)):
React + Vite + TypeScript в `web/`, API и статику раздаёт тот же Express, что и `/health`.

```bash
npm --prefix web install   # один раз
npm run web:dev            # Vite на :5173, /api проксируется на бота (:3000)
npm run web:build          # сборка в web/dist — её раздаёт бот (npm run dev / npm start)
npm run web:test           # vitest
```

В `.env` нужны `WEB_SESSION_SECRET` (подпись cookie-сессии) и для локальной разработки
`WEB_DEV_LOGIN_ID` — Telegram id игрока, за которого входить кнопкой «Войти как разработчик»
(виджет «Войти с Telegram» работает только на домене, заданном у бота в BotFather `/setdomain`).
На Heroku `heroku-postbuild` собирает фронт сам.

## Деплой (Heroku)

`Procfile` содержит два процесса: `web` (бот) и `worker` (симуляция). Нужны `BOT_TOKEN` и
аддон Heroku Postgres. После первого деплоя:

```bash
heroku run npm run migrate
```

```bash
heroku run npm run world:generate
```

```bash
heroku ps:scale worker=1
```
