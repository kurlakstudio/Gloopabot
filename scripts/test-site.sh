#!/usr/bin/env bash
# Тестовый сайт test.afkslime.com с этого мака: сборка фронта, бот, воркер, туннель Cloudflare.
# Памятка: docs/tech/test-domain.md. Ctrl+C останавливает всё.
set -euo pipefail
cd "$(dirname "$0")/.."

TUNNEL="${TUNNEL_NAME:-gloopabot-test}"

if pgrep -f "node.*index.js" >/dev/null; then
  echo "Бот уже запущен (pgrep node.*index.js) — один токен, один поллинг. Останови его." >&2
  exit 1
fi

npm run web:build
# Лендинг afkslime.com (site/dist): отдаётся на хостах SITE_HOST из .env, сборка не обязательна для клиента.
npm run site:build || echo "⚠️ Лендинг не собрался — afkslime.com будет без него" >&2

# production: вход «как разработчик» выключен, cookie сессии secure (сайт идёт по HTTPS через туннель).
# dotenv не перекрывает переменные из окружения, поэтому NODE_ENV отсюда сильнее .env.
export NODE_ENV=production

pids=()
cleanup() { kill "${pids[@]}" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

node index.js & pids+=($!)
node worker.js & pids+=($!)
# caffeinate -i: мак не засыпает, пока работает туннель.
caffeinate -i cloudflared tunnel run "$TUNNEL" & pids+=($!)

# bash 3.2 на macOS без `wait -n`: ждём, пока жив каждый процесс.
while :; do
  for p in "${pids[@]}"; do kill -0 "$p" 2>/dev/null || break 2; done
  sleep 2
done
echo "Один из процессов завершился — останавливаю остальные." >&2
