'use strict';

const { Pool } = require('pg');

// Без DATABASE_URL бот работает в dev-режиме без БД: query() бросает понятную ошибку,
// а не висит на таймауте подключения.
let pool = null;

function isEnabled() {
  return Boolean(pool || process.env.DATABASE_URL);
}

/** @param {string} [connectionString] по умолчанию DATABASE_URL (тесты передают свою БД) */
async function init(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) {
    console.warn('[DATABASE] DATABASE_URL не задан — работаем без БД');
    return;
  }
  pool = new Pool({
    connectionString,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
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

async function close() {
  if (pool) await pool.end();
  pool = null;
}

module.exports = { init, query, transaction, close, isEnabled };
