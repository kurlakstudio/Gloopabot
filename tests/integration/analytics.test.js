'use strict';

// Аналитика (GDD §12.2) на PostgreSQL: первое действие за сутки МСК по last_active_at — общее для бота
// и сайта и без повторов после перезапуска; вход и первый вход нового игрока.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const players = require('../../src/repositories/players');
const analytics = require('../../src/services/analytics');
const { ensurePlayer } = require('../../src/services/playerService');
const world = require('../../src/repositories/world');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;

describeDb('daily_active по last_active_at (PostgreSQL)', () => {
  const tracked = [];
  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    analytics._set({ track: (id, e, p) => tracked.push([Number(id), e, p]), identify: () => {} });
  });
  afterAll(async () => { analytics._set(null); await database.close(); });
  beforeEach(async () => {
    tracked.length = 0;
    await database.query('DELETE FROM users WHERE user_id IN (900001, 900002)');
  });

  test('touchActive: первое за сутки — да; через минуту — нет; отметка вчера по Москве — снова да; раз в минуту, как раньше', async () => {
    await players.upsertUser(database, { userId: 900001, username: null, firstName: 'A', language: 'ru' });
    await database.query("UPDATE users SET last_active_at = NULL WHERE user_id = 900001");
    expect(await players.touchActive(database, 900001)).toEqual({ firstToday: true });
    expect(await players.touchActive(database, 900001)).toEqual({ firstToday: false }); // < минуты — не пишет
    await database.query("UPDATE users SET last_active_at = now() - interval '30 seconds' WHERE user_id = 900001");
    expect(await players.touchActive(database, 900001)).toEqual({ firstToday: false });
    const before = (await database.query('SELECT last_active_at FROM users WHERE user_id = 900001')).rows[0].last_active_at;
    expect(Date.now() - new Date(before).getTime()).toBeGreaterThan(20000); // регрессия: в пределах минуты отметка не двигается
    await database.query("UPDATE users SET last_active_at = now() - interval '2 days' WHERE user_id = 900001");
    expect(await players.touchActive(database, 900001)).toEqual({ firstToday: true });
    expect(await players.touchActive(database, 999999)).toEqual({ firstToday: false }); // нет игрока
  });

  test('ensurePlayer: новый игрок с клиентом — daily_active; повторный вход в те же сутки — нет; без клиента — не считается', async () => {
    jest.spyOn(world, 'getRandomSpawnCell').mockResolvedValue({ q: 0, r: 0 });
    const cell = (await database.query('SELECT q, r FROM cells LIMIT 1')).rows[0];
    if (!cell) return; // мира нет — проверено в unit
    world.getRandomSpawnCell.mockResolvedValue(cell);
    await ensurePlayer(database, { userId: 900002, username: null, firstName: 'B', language: 'ru', platform: 'web' });
    await ensurePlayer(database, { userId: 900002, username: null, firstName: 'B', language: 'ru', platform: 'web' });
    expect(tracked.filter(([id, e]) => id === 900002 && e === 'daily_active')).toEqual([[900002, 'daily_active', { platform: 'web' }]]);
    await database.query("UPDATE users SET last_active_at = now() - interval '2 days' WHERE user_id = 900002");
    await ensurePlayer(database, { userId: 900002, username: null, firstName: 'B', language: 'ru' });
    expect(tracked.filter(([id, e]) => id === 900002 && e === 'daily_active')).toHaveLength(1);
    world.getRandomSpawnCell.mockRestore();
  });
});
