# Лендинг afkslime.com

Промо-страница игры (сделана 2026-12-17): зовёт в бота @Gloopabot, в веб-клиент и в чат альфы
@AFKSlime, показывает цифры свежего отчёта альфы и все отчёты.

## Как устроено

- `site/` — Astro (как `../Farm-tg/site`), собирается в `site/dist`. RU — `/`, EN — `/en/`.
- Тексты — `site/src/i18n.ts`, адреса бота, чата и веб-клиента — `site/src/config.ts`.
- «Как играть» — `/how-to-play/` и `/en/how-to-play/`: тексты `site/src/howto.ts`, вёрстка `HowToPlay.astro`. Меняется путь новичка
  (GDD §9.2), вдохновение (§7.1.2) или кончается тест — поправить и там.
- Отчёты альфы читаются при сборке из `docs/reports/alpha-YYYY-MM-DD.html`
  (`site/src/lib/reports.ts`): каждый отдаётся как есть по `/alpha/YYYY-MM-DD/`, на главной — список
  (свежий первым) и плашки `.kpi` свежего отчёта. **Новый отчёт = положить файл в `docs/reports/`
  и его английский перевод в `docs/reports/en/` с тем же именем, потом задеплоить**, код не трогать. Плашки берутся из разметки `<div class="kpi"><b>…</b><span>…</span><small>…</small></div>`;
  на `/en/` — из английского файла.
- **Английская версия обязательна у каждого отчёта**: `docs/reports/en/alpha-YYYY-MM-DD.html` → `/en/alpha/YYYY-MM-DD/`, те же числа,
  термины — из `src/locales/en.json` (род на сайте — clan), ссылки на прошлые отчёты — `/en/alpha/…`. Проверяет
  `tests/unit/alpha-reports.test.js`. Между версиями — hreflang и ссылка «In English» / «По-русски» в шапке.
- На сайте отчёт дополняется при сборке (`reportPage` в `reports.ts`): заголовок «<h1> | AFK Slime», description из
  первого абзаца после `<h1>`, canonical, Open Graph, JSON-LD BlogPosting, ссылка на главную. Ссылки на прошлые отчёты
  вида `claude.ai/artifact/<id>` заменяются на `/alpha/<дата>/` по словарю `ARTIFACT_DATES` — **новый отчёт со ссылкой
  на артефакт прошлого = добавить id в словарь**. Отчёты входят в sitemap (`customPages` в `astro.config.mjs`).
- `/llms.txt` — справка об игре для нейросетей, собирается из `i18n.ts` и списка отчётов. `public/robots.txt` — со строкой
  Sitemap (если Cloudflare подменяет robots.txt своим — выключить managed robots.txt в Cloudflare).
- Аналитика — GoatCounter https://afkslime.goatcounter.com (без cookie, плашка согласия не нужна): `site/src/lib/analytics.ts`,
  на лендинге и в отчётах, только на хосте afkslime.com. Событие `play-click` — клик по кнопке с `data-cta`, ссылке в Telegram или веб-клиент.
- IndexNow (Яндекс, Bing): ключ — файл `site/public/d3d595e4977f75070f18bbbcce6b0cf3.txt` (**не удалять**); новые страницы
  отправляет farm-seo: `SITE=afkslime python3 scripts/seo.py indexnow https://afkslime.com [url …]`.
- Кнопки «Играть в Telegram» ведут на `botLink('<язык>_<кнопка>')` → `t.me/Gloopabot?start=site_ru_hero`: бот пишет новому игроку
  источник `site` и метку (GDD §12.1). Новую кнопку на бота — тоже через `botLink`.
- Индексация: клиент игры и все хосты не из `SITE_HOST` отдаются с `X-Robots-Tag: noindex, nofollow` (`siteStatic.js`).
- Арт — `site/src/assets/*.jpg`, сгенерирован в ChatGPT (Claude in Chrome) по образцу
  `web/public/slime.png`; исходники PNG — `~/Downloads/afkslime_art/`. Astro сам режет их в webp
  нескольких размеров. `public/og.jpg` (1200×630) — кадр из `hero.jpg`, превью ссылки в Telegram.

## Отдача

Тот же Express, что у клиента игры (`src/services/webServer.js` → `src/services/siteStatic.js`):

- хост из `SITE_HOST` (через запятую: `afkslime.com,www.afkslime.com`) → лендинг из `site/dist`,
  чужой путь → его 404; `/api/*` и `/health` идут дальше как раньше;
- любой другой хост (`test.afkslime.com`, `localhost`, `*.herokuapp.com`) → клиент игры `web/dist`;
- нет `SITE_HOST` или `site/dist` → лендинга нет, всё как до него.

Сборка на Heroku — в `heroku-postbuild` (корневой `package.json`); упала — бот деплоится без лендинга
(в логе сборки `[SITE]`). При старте web-процесса в логе `[WEB] Лендинг site/dist на …`.

## Локально

```bash
npm run site:dev     # http://localhost:4321 — живая правка
npm run site:build   # site/dist
```

В dev-сервере Astro отчёт открывается по `/alpha/2026-12-17/index.html` (со слэшем — 404); в сборке и
через Express работают оба адреса.

## Чтобы включить на проде

1. DNS `afkslime.com` (и `www`) → приложение (Cloudflare: CNAME на Heroku / туннель).
2. `heroku domains:add afkslime.com` (+ `www.afkslime.com`), env `SITE_HOST=afkslime.com,www.afkslime.com`.
3. Веб-клиент остаётся на своём адресе (`WEB_CLIENT_URL` в `site/src/config.ts`, сейчас
   `https://test.afkslime.com`) — поменять там, когда у клиента будет боевой адрес.
