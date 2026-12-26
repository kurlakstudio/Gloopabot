'use strict';

// Сгенерировать Междуречье и записать в БД (техдизайн слоя 1, §6).
// Запуск: npm run world:generate [-- --seed 123]
// Отказывается перезаписывать мир, в котором уже есть слаймы.
// npm run world:generate -- --names-only — обновить только названия территорий, районов и
// регионов (по ключам), не трогая клетки и игроков: безопасно на живом мире.
// npm run world:generate -- --update-terrain — обновить ландшафт клеток и названия на живом
// мире; разрешено, только если раскладка клеток по территориям не изменилась.

require('dotenv').config();
const database = require('../src/services/database');
const { generateMezhdurechye, DEFAULT_SEED } = require('../src/worldgen/generate');

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** Записать сгенерированный мир. Экспортируется для интеграционных тестов. */
async function writeWorld(db, world) {
  const { rows } = await db.query('SELECT count(*)::int AS n FROM slimes');
  if (rows[0].n > 0) throw new Error(`[WORLD] В мире уже ${rows[0].n} слаймов — перезапись запрещена`);

  await db.query('DELETE FROM cells');
  await db.query('DELETE FROM territories');
  await db.query('DELETE FROM districts');
  await db.query('DELETE FROM regions');
  await db.query('DELETE FROM biomes');

  const biome = (await db.query(
    'INSERT INTO biomes (key, name_ru, name_en) VALUES ($1, $2, $3) RETURNING id',
    [world.biome.key, world.biome.name_ru, world.biome.name_en]
  )).rows[0];

  const regionId = {};
  for (const r of world.regions) {
    regionId[r.key] = (await db.query(
      'INSERT INTO regions (biome_id, key, name_ru, name_en) VALUES ($1, $2, $3, $4) RETURNING id',
      [biome.id, r.key, r.name_ru, r.name_en]
    )).rows[0].id;
  }
  const districtId = {};
  for (const d of world.districts) {
    districtId[d.key] = (await db.query(
      'INSERT INTO districts (region_id, key, name_ru, name_en) VALUES ($1, $2, $3, $4) RETURNING id',
      [regionId[d.region], d.key, d.name_ru, d.name_en]
    )).rows[0].id;
  }
  const territoryId = {};
  for (const t of world.territories) {
    territoryId[t.key] = (await db.query(
      `INSERT INTO territories (district_id, key, name_ru, name_en, is_starter_zone)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [districtId[t.district], t.key, t.name_ru, t.name_en, t.is_starter_zone]
    )).rows[0].id;
  }
  // Клетки — одним запросом через unnest.
  await db.query(
    `INSERT INTO cells (q, r, terrain, territory_id)
     SELECT * FROM unnest($1::int[], $2::int[], $3::text[], $4::int[])`,
    [
      world.cells.map((c) => c.q),
      world.cells.map((c) => c.r),
      world.cells.map((c) => c.terrain),
      world.cells.map((c) => (c.territoryKey ? territoryId[c.territoryKey] : null))
    ]
  );
  return { territories: world.territories.length, cells: world.cells.length };
}

/** Обновить только названия (по ключам). Экспортируется для тестов. */
async function updateNames(db, world) {
  let updated = 0;
  for (const [table, list] of [['regions', world.regions], ['districts', world.districts], ['territories', world.territories]]) {
    for (const x of list) {
      const res = await db.query(
        // Переименованное игроком (GDD §3.8.3) не трогаем: обновляется только имя, данное миром.
        `UPDATE ${table} SET
           name_ru = CASE WHEN base_name_ru IS NULL THEN $2 ELSE name_ru END, name_en = CASE WHEN base_name_ru IS NULL THEN $3 ELSE name_en END,
           base_name_ru = CASE WHEN base_name_ru IS NULL THEN NULL ELSE $2 END, base_name_en = CASE WHEN base_name_ru IS NULL THEN NULL ELSE $3 END
         WHERE key = $1`, [x.key, x.name_ru, x.name_en]);
      updated += res.rowCount;
    }
  }
  return updated;
}

/**
 * Обновить ландшафт клеток (и названия) на живом мире. Раскладка клеток по территориям
 * должна совпадать с новой генерацией — иначе отказ: тогда нужна полная перегенерация.
 * @returns {{ changed: number, names: number }}
 */
async function updateTerrain(db, world) {
  const { rows } = await db.query(
    'SELECT c.q, c.r, c.terrain, t.key AS territory_key FROM cells c LEFT JOIN territories t ON t.id = c.territory_id'
  );
  const current = new Map(rows.map((c) => [`${c.q},${c.r}`, c]));
  if (current.size !== world.cells.length) {
    throw new Error(`[WORLD] В базе ${current.size} клеток, в генерации ${world.cells.length} — нужна полная перегенерация`);
  }
  const changes = [];
  for (const c of world.cells) {
    const cur = current.get(`${c.q},${c.r}`);
    if (!cur || (cur.territory_key || null) !== (c.territoryKey || null)) {
      throw new Error(`[WORLD] Клетка (${c.q}, ${c.r}) в другой территории — нужна полная перегенерация`);
    }
    if (cur.terrain !== c.terrain) changes.push(c);
  }
  for (const c of changes) {
    await db.query('UPDATE cells SET terrain = $3 WHERE q = $1 AND r = $2', [c.q, c.r, c.terrain]);
  }
  const names = await updateNames(db, world);
  return { changed: changes.length, names };
}

async function main() {
  const seed = Number(argValue('--seed')) || DEFAULT_SEED;
  if (process.argv.includes('--update-terrain')) {
    await database.init();
    if (!database.isEnabled()) throw new Error('Нужен DATABASE_URL');
    const res = await database.transaction((db) => updateTerrain(db, generateMezhdurechye(seed)));
    console.log(`[WORLD] Ландшафт обновлён (seed ${seed}): ${res.changed} клеток, названий ${res.names}`);
    await database.close();
    return;
  }
  if (process.argv.includes('--names-only')) {
    await database.init();
    if (!database.isEnabled()) throw new Error('Нужен DATABASE_URL');
    const n = await database.transaction((db) => updateNames(db, generateMezhdurechye(seed)));
    console.log(`[WORLD] Названия обновлены (seed ${seed}): ${n} записей`);
    await database.close();
    return;
  }
  await database.init();
  if (!database.isEnabled()) throw new Error('Нужен DATABASE_URL');
  const world = generateMezhdurechye(seed);
  const stats = await database.transaction((db) => writeWorld(db, world));
  console.log(`[WORLD] Междуречье записано (seed ${seed}): ${stats.territories} территорий, ${stats.cells} клеток`);
  await database.close();
}

if (require.main === module) {
  main().catch(async (err) => {
    console.error(err.message || err);
    await database.close();
    process.exit(1);
  });
}

module.exports = { writeWorld, updateNames, updateTerrain };
