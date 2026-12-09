'use strict';

// Сбросить мир и игроков и сгенерировать Междуречье заново (GDD §15.4). Только для разработки:
// стирает ВСЕ игровые таблицы (игроки, слаймы, роды, постройки, земли, журнал, очереди…),
// кроме учёта миграций. Запуск: npm run world:reset -- --yes [--seed 123]
// Без --yes ничего не делает; при NODE_ENV=production — отказывается.

require('dotenv').config();
const database = require('../src/services/database');
const { generateMezhdurechye, DEFAULT_SEED } = require('../src/worldgen/generate');
const { writeWorld } = require('./generate-world');

const KEEP = new Set(['schema_migrations']);

/** Стереть все игровые таблицы и записать новый мир. Экспортируется для тестов. */
async function resetWorld(db, world) {
  const { rows } = await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
  const tables = rows.map((r) => r.tablename).filter((t) => !KEEP.has(t));
  if (tables.length) await db.query(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
  return writeWorld(db, world);
}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('[RESET] На продакшене сброс мира запрещён');
  if (!process.argv.includes('--yes')) {
    console.log('[RESET] Сотрёт мир и ВСЕХ игроков. Чтобы подтвердить: npm run world:reset -- --yes');
    return;
  }
  const i = process.argv.indexOf('--seed');
  const seed = i >= 0 ? Number(process.argv[i + 1]) : DEFAULT_SEED;
  await database.init();
  const res = await database.transaction((db) => resetWorld(db, generateMezhdurechye(seed)));
  console.log(`[RESET] ✅ Мир пересоздан (seed ${seed}): ${res.territories} территорий, ${res.cells} клеток; игроков нет`);
  await database.close();
}

if (require.main === module) {
  main().catch(async (err) => {
    console.error(err.message);
    await database.close().catch(() => {});
    process.exit(1);
  });
}

module.exports = { resetWorld };
