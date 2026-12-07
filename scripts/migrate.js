'use strict';

// Применяет sql/migrations/*.sql по порядку имени, каждую ровно один раз.
// Учёт — в таблице schema_migrations. Запуск: npm run migrate

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const database = require('../src/services/database');

const DIR = path.join(__dirname, '..', 'sql', 'migrations');

/** Применить недостающие миграции. Экспортируется для интеграционных тестов. */
async function applyMigrations(db, { log = console.log } = {}) {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  const { rows } = await db.query('SELECT name FROM schema_migrations');
  const applied = new Set(rows.map((r) => r.name));

  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(DIR, file), 'utf-8');
    await db.transaction(async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
    });
    log(`[MIGRATE] ✅ ${file}`);
  }
}

async function main() {
  await database.init();
  if (!database.isEnabled()) process.exit(1);
  await applyMigrations(database);
  await database.close();
}

if (require.main === module) {
  main().catch(async (err) => {
    console.error('[MIGRATE] ❌', err);
    await database.close();
    process.exit(1);
  });
}

module.exports = { applyMigrations };
