'use strict';

// Появление нового слайма — в случайной проходимой клетке стартовой зоны (GDD §15.4).

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { ensurePlayer } = require('../../src/services/playerService');
const world = require('../../src/repositories/world');
const { TERRAINS } = require('../../src/constants/terrain');
const { hasFoodAt } = require('../../src/sim/gathering');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;

describeDb('спавн в стартовой зоне (PostgreSQL)', () => {
  let starter;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    starter = (await database.query(`SELECT c.q, c.r, c.terrain FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE t.is_starter_zone ORDER BY c.q, c.r`)).rows;
  });

  afterAll(async () => {
    await database.close();
  });

  const realFn = world.getRandomSpawnCell.real;
  const real = (random) => realFn(database, random);
  const key = (c) => `${c.q},${c.r}`;

  test('случайная клетка — всегда в стартовой зоне и проходима, клеток больше одной', async () => {
    const zone = new Map(starter.map((c) => [key(c), c.terrain]));
    const seen = new Set();
    for (let i = 0; i < 20; i++) {
      const c = await real(() => i / 20);
      expect(zone.has(key(c))).toBe(true);
      expect(TERRAINS[zone.get(key(c))].passable).toBe(true);
      seen.add(key(c));
    }
    expect(seen.size).toBeGreaterThan(5);
    // Крайние значения random не выходят за список.
    expect(zone.has(key(await real(() => 0)))).toBe(true);
    expect(zone.has(key(await real(() => 0.9999999)))).toBe(true);
  });

  test('рождение — только где растёт еда: луг, поле, роща, берег; не пойма и не холм (баг 2026-12-14)', async () => {
    const zone = new Map(starter.map((c) => [key(c), c.terrain]));
    const terrains = new Set();
    for (let i = 0; i < 200; i++) terrains.add(zone.get(key(await real(() => i / 200))));
    for (const t of terrains) expect(hasFoodAt(t)).toBe(true);
    expect([...terrains].some((t) => ['floodplain', 'hill'].includes(t))).toBe(false);
    // Зона не пустеет: клеток с едой в ней достаточно.
    expect(starter.filter((c) => hasFoodAt(c.terrain)).length).toBeGreaterThan(5);
  });

  test('центр зоны для «Идти к…» остаётся прежним (регрессия getSpawnCell)', async () => {
    const center = await world.getSpawnCell(database);
    const best = starter.reduce((b, c) => (Math.abs(c.q) + Math.abs(c.r) + Math.abs(c.q + c.r)
      < Math.abs(b.q) + Math.abs(b.r) + Math.abs(b.q + b.r) ? c : b));
    expect(Math.abs(center.q) + Math.abs(center.r) + Math.abs(center.q + center.r))
      .toBe(Math.abs(best.q) + Math.abs(best.r) + Math.abs(best.q + best.r));
  });

  test('новый игрок появляется в клетке, которую выбрал случайный спавн', async () => {
    const stub = world.getRandomSpawnCell;
    world.getRandomSpawnCell = realFn;
    try {
      const a = await ensurePlayer(database, { userId: 9101, firstName: 'A', language: 'ru', random: () => 0 });
      const b = await ensurePlayer(database, { userId: 9102, firstName: 'B', language: 'ru', random: () => 0.9999 });
      expect({ q: a.slime.q, r: a.slime.r }).toEqual(await real(() => 0));
      expect({ q: b.slime.q, r: b.slime.r }).toEqual(await real(() => 0.9999));
      expect(key(a.slime)).not.toBe(key(b.slime));
    } finally {
      world.getRandomSpawnCell = stub;
    }
  });
});
