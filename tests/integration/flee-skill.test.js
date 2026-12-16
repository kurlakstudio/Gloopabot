// Навык «Бегство» (GDD §3.12.3, §5.2; пожелание игрока 2026-12-16): бегство из боя с монстром
// растит практику — удачное полностью, неудачное наполовину; шанс поднимается с практикой.
// Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createCombatService } = require('../../src/services/combatService');
const { ensurePlayer } = require('../../src/services/playerService');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { MONSTERS } = require('../../src/constants/monsters');
const { NEUTRAL_TIME } = require('../utils/world-time');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;

describeDb('навык «Бегство» в бою с монстром (PostgreSQL)', () => {
  let clock;
  let combat;
  let roll;
  let cell;
  let nextUser = 6800;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.INSPIRATION_MODE = 'test';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    cell = (await database.query("SELECT q, r FROM cells WHERE terrain = 'meadow' ORDER BY abs(q) + abs(r) LIMIT 1")).rows[0];
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  beforeEach(() => {
    clock = createFakeClock(NEUTRAL_TIME);
    roll = 0;
    combat = createCombatService({ database, clock, rng: { next: () => roll } });
  });

  async function fighter() {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'F', language: 'ru' });
    const m = MONSTERS.biter_hare;
    const activity = {
      type: 'fight', monster: 'biter_hare', monster_hp: m.hp, monster_max: m.hp, round: 1, last: null, afk: false,
      tactic: 'block', started_at: clock.now().toISOString(), turn_until: clock.now().toISOString()
    };
    await database.query('UPDATE slimes SET q = $2, r = $3, activity = $4 WHERE id = $1', [slime.id, cell.q, cell.r, JSON.stringify(activity)]);
    return slime;
  }
  const fleePractice = async (id) => Number((await items.getSkill(database, id, 'flee')).practice);

  test('удачное бегство — бой кончен, практика «Бегства» +1, удачная ручная попытка', async () => {
    const s = await fighter();
    roll = 0.1;
    expect((await combat.act(s.id, 'flee')).outcome).toBe('fled');
    expect((await players.getSlime(database, s.id)).activity).toBeNull();
    const skill = await items.getSkill(database, s.id, 'flee');
    expect(Number(skill.practice)).toBeCloseTo(1);
    expect(Number(skill.manual_successes)).toBe(1);
  });

  test('неудачное бегство — бой идёт, практика растёт наполовину', async () => {
    const s = await fighter();
    roll = 0.9;
    expect((await combat.act(s.id, 'flee')).outcome).toBe('continue');
    expect((await players.getSlime(database, s.id)).activity).toMatchObject({ type: 'fight', monster: 'biter_hare' });
    expect(await fleePractice(s.id)).toBeCloseTo(0.5);
  });

  test('шанс от практики: бросок 0,55 — новичок не убежал, с практикой 100 — убежал', async () => {
    const novice = await fighter();
    roll = 0.55;
    expect((await combat.act(novice.id, 'flee')).outcome).toBe('continue');

    const runner = await fighter();
    await items.saveSkill(database, runner.id, 'flee', { practice: 100, manual_successes: 0, mastered_at: null }, clock.now());
    expect((await combat.act(runner.id, 'flee')).outcome).toBe('fled');
  });
});
