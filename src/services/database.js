'use strict';

const { Pool, Client } = require('pg');

// Без DATABASE_URL бот работает в dev-режиме без БД: query() бросает понятную ошибку,
// а не висит на таймауте подключения.
let pool = null;
let connectionConfig = null;

function isEnabled() {
  return Boolean(pool || process.env.DATABASE_URL);
}

/** @param {string} [connectionString] по умолчанию DATABASE_URL (тесты передают свою БД) */
async function init(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) {
    console.warn('[DATABASE] DATABASE_URL не задан — работаем без БД');
    return;
  }
  connectionConfig = {
    connectionString,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false }
  };
  pool = new Pool({
    ...connectionConfig,
    max: 20,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 3000,
    statement_timeout: 10000
  });
  await pool.query('SELECT 1');
  console.log('[DATABASE] Подключено');
}

function query(text, params) {
  if (!pool) throw new Error('[DATABASE] БД не инициализирована');
  return pool.query(text, params);
}

/** Выполняет fn(client) в транзакции; при ошибке — ROLLBACK. */
async function transaction(fn) {
  if (!pool) throw new Error('[DATABASE] БД не инициализирована');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * LISTEN channel на отдельном соединении (не из пула: оно занято всё время).
 * handler(payloadString) на каждый NOTIFY; при обрыве — переподключение через retryMs.
 * @returns {{ ready: Promise<void>, close: () => Promise<void> }}
 */
function listen(channel, handler, { retryMs = 3000, log = console } = {}) {
  if (!connectionConfig) throw new Error('[DATABASE] БД не инициализирована');
  let client = null;
  let closed = false;
  let timer = null;
  let resolveReady;
  const ready = new Promise((resolve) => { resolveReady = resolve; });

  async function connect() {
    if (closed) return;
    client = new Client(connectionConfig);
    client.on('notification', (msg) => { if (msg.channel === channel) handler(msg.payload); });
    client.on('error', (err) => {
      log.error(`[DATABASE] LISTEN ${channel}: соединение потеряно — ${err.message}`);
      reconnect();
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${channel}`);
      resolveReady();
    } catch (err) {
      log.error(`[DATABASE] LISTEN ${channel}: не удалось подключиться — ${err.message}`);
      reconnect();
    }
  }

  function reconnect() {
    if (closed || timer) return;
    const old = client;
    client = null;
    if (old) old.end().catch(() => {});
    timer = setTimeout(() => { timer = null; connect(); }, retryMs);
  }

  connect();
  return {
    ready,
    async close() {
      closed = true;
      if (timer) clearTimeout(timer);
      if (client) await client.end().catch(() => {});
      client = null;
    }
  };
}

async function close() {
  if (pool) await pool.end();
  pool = null;
  connectionConfig = null;
}

module.exports = { init, query, transaction, close, isEnabled, listen };
