#!/usr/bin/env node
'use strict';

// Нагрузочная проверка живого обновления сайта (docs/tech/web-client.md, этап 8): N подключений к
// GET /api/events, затем M событий рода через pg_notify (тот же канал, что шлют воркер и сервисы) —
// сколько держит процесс сайта, за сколько событие доходит до всех, теряются ли события.
//
// Сессии — подписанные cookie настоящих игроков из БД (WEB_SESSION_SECRET должен совпадать с
// сервером); подключения раскладываются по родам по кругу, как реальная раздача по houseId.
// В БД ничего не пишет: только SELECT и pg_notify.
//
//   WEB_SESSION_SECRET=… DATABASE_URL=… node scripts/sse-load.js --url http://localhost:3100 \
//     --clients 500 --events 20 [--pid <pid сервера>] [--interval 200]

const http = require('http');
const https = require('https');
const { Client } = require('pg');
const session = require('../src/web/session');
const { HOUSE_EVENTS_CHANNEL } = require('../src/repositories/events');

function args(argv) {
  const out = { url: 'http://localhost:3100', clients: 200, events: 20, interval: 200, pid: null, timeoutMs: 30000 };
  for (let i = 2; i < argv.length; i += 2) {
    const k = argv[i].replace(/^--/, '');
    const v = argv[i + 1];
    if (k === 'url') out.url = v;
    else if (['clients', 'events', 'interval', 'pid'].includes(k)) out[k] = Number(v);
    else if (k === 'timeout') out.timeoutMs = Number(v);
  }
  return out;
}

/** Перцентиль отсортированного массива. */
function pct(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

/** Разбор потока SSE: колбэк на каждое событие { event, data }. */
function sseParser(onEvent) {
  let buf = '';
  return (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = 'message';
      const data = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trim());
      }
      if (data.length) onEvent({ event, data: data.join('\n') });
    }
  };
}

function rssKb(pid) {
  if (!pid) return null;
  try {
    return Number(require('child_process').execSync(`ps -o rss= -p ${pid}`).toString().trim()) || null;
  } catch { return null; }
}

function connect(base, userId, stats) {
  const url = new URL('/api/events', base);
  const lib = url.protocol === 'https:' ? https : http;
  const started = Date.now();
  return new Promise((resolve) => {
    const req = lib.get(url, { agent: false, headers: { Cookie: `${session.COOKIE}=${session.issueToken(userId)}`, Accept: 'text/event-stream' } }, (res) => {
      if (res.statusCode !== 200) { stats.failed++; res.resume(); return resolve(null); }
      res.setEncoding('utf8');
      const client = { userId, houseId: null, got: new Map(), req };
      res.on('data', sseParser(({ event, data }) => {
        if (event === 'hello') {
          client.houseId = JSON.parse(data).houseId;
          stats.connectMs.push(Date.now() - started);
          resolve(client);
        } else if (event === 'house') {
          const e = JSON.parse(data);
          if (e.loadSeq != null) client.got.set(e.loadSeq, Date.now() - e.sentAt);
        }
      }));
      res.on('end', () => { stats.dropped++; });
    });
    req.on('error', () => { stats.failed++; resolve(null); });
  });
}

async function main() {
  const o = args(process.argv);
  if (!process.env.WEB_SESSION_SECRET) throw new Error('нужен WEB_SESSION_SECRET — тот же, что у сервера');
  const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === 'false' ? false : undefined });
  await db.connect();
  const users = (await db.query(`SELECT u.user_id FROM users u JOIN houses h ON h.user_id = u.user_id ORDER BY u.user_id`)).rows.map((r) => Number(r.user_id));
  if (!users.length) throw new Error('в БД нет игроков с родом');

  const stats = { connectMs: [], failed: 0, dropped: 0 };
  const rss0 = rssKb(o.pid);
  console.log(`[SSE] ${o.url}: ${o.clients} подключений по ${users.length} родам, ${o.events} событий на род`);
  const t0 = Date.now();
  const clients = [];
  // Подключаемся пачками по 50 — как приход игроков, а не один SYN-шторм.
  for (let i = 0; i < o.clients; i += 50) {
    const batch = [];
    for (let j = i; j < Math.min(o.clients, i + 50); j++) batch.push(connect(o.url, users[j % users.length], stats));
    clients.push(...(await Promise.all(batch)).filter(Boolean));
  }
  const connectTotal = Date.now() - t0;
  const rss1 = rssKb(o.pid);
  const houses = [...new Set(clients.map((c) => c.houseId))];

  for (let seq = 0; seq < o.events; seq++) {
    for (const h of houses) {
      const payload = JSON.stringify({ houseId: h, type: 'load', loadSeq: seq, sentAt: Date.now() });
      await db.query('SELECT pg_notify($1, $2)', [HOUSE_EVENTS_CHANNEL, payload]);
    }
    await new Promise((r) => setTimeout(r, o.interval));
  }
  // Дать дойти последним.
  const deadline = Date.now() + Math.min(o.timeoutMs, 5000);
  while (Date.now() < deadline && clients.some((c) => c.got.size < o.events)) await new Promise((r) => setTimeout(r, 100));
  const rss2 = rssKb(o.pid);

  const lat = clients.flatMap((c) => [...c.got.values()]).sort((a, b) => a - b);
  const expected = clients.length * o.events;
  const conn = stats.connectMs.sort((a, b) => a - b);
  const report = {
    clients: clients.length, failed: stats.failed, dropped: stats.dropped, houses: houses.length,
    connect: { totalMs: connectTotal, p50: pct(conn, 50), p95: pct(conn, 95), max: conn[conn.length - 1] ?? null },
    events: { expected, delivered: lat.length, lost: expected - lat.length },
    latencyMs: { p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99), max: lat[lat.length - 1] ?? null },
    serverRssMb: o.pid ? { before: rss0 && Math.round(rss0 / 1024), connected: rss1 && Math.round(rss1 / 1024), after: rss2 && Math.round(rss2 / 1024), perClientKb: rss0 && rss1 && clients.length ? Math.round((rss1 - rss0) / clients.length) : null } : null
  };
  console.log(JSON.stringify(report, null, 2));
  for (const c of clients) c.req.destroy();
  await db.end();
  return report;
}

if (require.main === module) {
  main().then(() => process.exit(0), (err) => { console.error('[SSE]', err.message); process.exit(1); });
}

module.exports = { sseParser, pct, args };
