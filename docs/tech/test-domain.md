# Тестовый сайт test.afkslime.com с макбука

Сайт не статический: фронт ходит в API бота (`/api/*`, SSE). Поэтому наружу выставляется сам бот
с локального мака через **Cloudflare Tunnel**: `cloudflared` держит исходящее соединение с
Cloudflare, и `test.afkslime.com` отдаёт `http://localhost:3000`. Роутер, белый IP и сертификаты
не нужны. Поддомен, а не `/test`, — потому что во фронте все пути абсолютные (`/api`, `/ui`).

## Один раз

1. Аккаунт Cloudflare → *Add a domain* → `afkslime.com` (план Free).
2. В Porkbun у домена заменить nameserver'ы на два, которые выдал Cloudflare. Ждать, пока
   Cloudflare покажет домен *Active* (обычно минуты, до суток).
3. `brew install cloudflared` (уже стоит).
4. Войти и создать туннель:

   ```bash
   cloudflared tunnel login
   ```

   ```bash
   cloudflared tunnel create gloopabot-test
   ```

   ```bash
   cloudflared tunnel route dns gloopabot-test test.afkslime.com
   ```

5. `~/.cloudflared/config.yml` (`<UUID>` — из вывода `tunnel create`):

   ```yaml
   tunnel: gloopabot-test
   credentials-file: /Users/<user>/.cloudflared/<UUID>.json
   ingress:
     - hostname: test.afkslime.com
       service: http://localhost:3000
     - service: http_status:404
   ```

6. @BotFather → `/setdomain` → тестовый бот → `test.afkslime.com` (иначе не работает
   «Войти с Telegram»).

## Запуск

```bash
scripts/test-site.sh
```

Собирает фронт, запускает бот и воркер с `NODE_ENV=production` и туннель под `caffeinate`.
Ctrl+C гасит всё. Локальный `npm run dev` в это время запускать нельзя (тот же `BOT_TOKEN`).
Службы launchd `com.kurlak.gloopabot.bot` / `.worker` (`~/Library/LaunchAgents`, `KeepAlive`)
перед запуском надо выгрузить — иначе `kill` бесполезен, они поднимаются снова в dev-режиме.

Туннель на этом маке уже создан: `gloopabot-test`, CNAME `test.afkslime.com` в Cloudflare,
конфиг `~/.cloudflared/config.yml`.

Лендинг `afkslime.com` и `www.afkslime.com` идут через тот же туннель: в `ingress` — оба хоста на
`http://localhost:3000`, CNAME — `cloudflared tunnel route dns gloopabot-test afkslime.com` (и `www`),
в `.env` — `SITE_HOST=afkslime.com,www.afkslime.com` ([landing.md](landing.md)). Без CNAME Cloudflare
отдаёт свою заглушку «404 (002) pixie proxy».

## Почему production

`NODE_ENV=production` выключает вход «как разработчик» (`WEB_DEV_LOGIN_ID`, `src/web/routes.js`) —
иначе любой посетитель зашёл бы под этим игроком — и ставит cookie сессии `secure`. Остальное
(`BOT_ENV=test`, `INSPIRATION_MODE=test`, локальная база) берётся из `.env` как есть.

## Ограничения

Сайт жив, пока мак не спит, а скрипт запущен. База — локальная, общая с разработкой.
