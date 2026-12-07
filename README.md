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
