# CLAUDE.md

Guidance for Claude Code in this repository.

## Project status

**Development of layers 1–2 (GDD §14.4: simulation core, slime life) may start.** Game code is
written only for GDD sections marked «✅ утверждён» in [docs/gdd/README.md](docs/gdd/README.md) —
as of 2026-12-10: §3.1–3.15, §4.1–4.2, §4.4, §5, §6.1 (no caravans), §6.3, §6.5, §7.1, §8.1–8.2, §8.4, §12.1–12.2, §13, §15. Everything else is still a draft. Do not invent
mechanics in code — propose them in the GDD first. Architecture rules (scheduled events, no
global tick, pure `src/sim/`, relational backbone) are in GDD §13.

Stack mirrors the sibling repo `../Farm-tg`: Node 22, grammY (+ runner, auto-retry, throttler),
PostgreSQL via `pg`, Express, node-cron, Amplitude, Jest, Heroku. When in doubt about a pattern,
look at how Farm-tg does it — and at its CLAUDE.md for the hard-won rules behind it.

## Commands

```bash
npm run dev          # bot (nodemon), needs .env (see .env.example)
npm run dev:worker   # worker: scheduler + outbox sender
npm start            # production bot; `npm run worker` — production worker
npm run migrate      # apply sql/migrations/*.sql once each
npm run world:generate  # generate Mezhdurechye into the DB (refuses if slimes exist)
npm test             # Jest
npm run lint:bugs    # bug-only ESLint rules (eslint-bugs.json)
npm run web:build    # site → web/dist (served by the bot's Express); npm run web:dev — Vite with /api proxy
npm run site:build   # landing afkslime.com → site/dist (Astro; served on SITE_HOST); npm run site:dev — dev server
```

How to run bot, worker and site locally (env, one polling per token, site without polling):
[docs/tech/local-run.md](docs/tech/local-run.md).

## Layout

| Path | Contents |
|---|---|
| `index.js` | bot init, middleware, handler registration, graceful shutdown |
| `src/handlers/` | `registerXxxHandlers(bot)` per section |
| `src/keyboards/` | inline keyboards |
| `worker.js` | worker process: scheduler (`src/worker/scheduler.js`) + outbox sender |
| `src/sim/` | pure rules (hex, pathfind, movement, clock, rng) — no DB, no Telegram |
| `src/worldgen/` | Mezhdurechye template + deterministic generator |
| `src/repositories/` | all SQL (world, players, events/journal/outbox); handlers never write SQL |
| `src/services/` | `database.js` (pool, `query`, `transaction`), movement, player, `webServer.js` |
| `src/models/`, `src/constants/` | data models, game constants (numbers from the GDD live here) |
| `src/locales/` | `ru.json` / `en.json`, `ctx.t(key, params)`; key sets must match (tested) |
| `sql/migrations/` | numbered SQL migrations, applied by `scripts/migrate.js` |
| `site/` | landing afkslime.com (Astro): texts `src/i18n.ts`, alpha reports read from `docs/reports/` at build — [docs/tech/landing.md](docs/tech/landing.md) |
| `docs/reports/` | alpha reports (`alpha-YYYY-MM-DD.html`), published on the landing at `/alpha/<date>/`; every report also needs its English version `docs/reports/en/alpha-YYYY-MM-DD.html` → `/en/alpha/<date>/` (tested) |
| `docs/gdd/` | game design document, one file per section |

## Rules

### GDD & terminology
- Every term is defined in `docs/gdd/00-glossary.md` before first use; a term not there is a doc bug.
- Definitions carry numbers. Unknown number → `TBD` + entry in the section's «Открытые вопросы».
- One concept — one name. Internal identifiers (code, DB, locale keys) use the glossary `key`.
- If implementation forces a term or number to change, **edit the GDD in the same commit**.

### Database
- The assistant has **no access to production DB**. Need data → write a read-only SQL query and ask
  the user to run it.
- Schema changes only via a new file in `sql/migrations/` — never edit an applied migration.
- Relational backbone, JSONB only for single-owner documents read whole (GDD §13.4.2). Anything
  that can change owner or location (items, slimes, territories, lots, inspirations) is a row —
  never a field inside another entity's JSONB. In doubt → table.
- Mass updates must not touch `last_active_at` (it is the clean source of DAU/retention).

### Tests
- Every feature ships with unit tests (`tests/unit/`) and, for handlers, integration tests
  (`tests/integration/`).
- Touching an existing class/service ⇒ add a regression test pinning its old behaviour.
- Grep a class for a method name before adding one — duplicate class members are legal JS and the
  later one silently wins. Run `npm run lint:bugs` before committing.

### i18n
- Every user-facing string goes through `ctx.t()`; add the key to **both** `ru.json` and `en.json`.

### Economy
- Every resource/currency must be visible in the player profile (once a profile exists).
- Every Telegram Stars spend is logged and counted in analytics.

### Git
- Several agents may work in this tree concurrently: stage explicit paths (`git add <file>`), never
  `git add -A`; never `git stash`/`reset --hard`/`checkout -- <file>`/`clean`.
