# Gloopabot

Игровой Telegram-бот. Сейчас идёт этап проектирования — см. [GDD](docs/gdd/README.md).

## Стек

Node.js 22 · [grammY](https://grammy.dev) (runner, auto-retry, throttler) · PostgreSQL (`pg`) ·
Express · node-cron · Amplitude · Jest · Heroku. Тот же, что у Farm-tg.

## Запуск локально

```bash
cp .env.example .env   # вписать BOT_TOKEN, при необходимости DATABASE_URL
npm install
npm run migrate        # если задан DATABASE_URL
npm run dev
```

Без `DATABASE_URL` бот стартует и отвечает на `/start`, но ничего не сохраняет.

## Деплой (Heroku)

`Procfile` и `app.json` готовы; нужны `BOT_TOKEN` и аддон Heroku Postgres. После первого деплоя:

```bash
heroku run npm run migrate
```
