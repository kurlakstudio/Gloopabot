// Интеграция подслоя 2b: снаряжение, охота и бой, гибель и воскрешение.
// Нужна DATABASE_URL_TEST (все таблицы в ней очищаются!). Без неё — пропуск.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createCombatService } = require('../../src/services/combatService');
const { createScheduler } = require('../../src/worker/scheduler');
const { ensurePlayer } = require('../../src/services/playerService');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { GEAR } = require('../../src/constants/equipment');
const { COMBAT } = require('../../src/constants/monsters');

const { BACKGROUND_NOOP } = require('../utils/background-events');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const HOUR = 60 * 60 * 1000;

// rng со значением 0: удача в добыче, монстр всегда играет по повадке, бегство удаётся.
const zeroRng = { next: () => 0 };

describeDb('подслой 2b: снаряжение и бой (PostgreSQL)', () => {
  let clock;
  let activity;
  let combat;
  let scheduler;
  let meadow;
  let grove;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    meadow = (await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE c.terrain = 'meadow' AND t.is_starter_zone ORDER BY abs(c.q) + abs(c.r) LIMIT 1`)).rows[0];
    grove = (await database.query("SELECT q, r FROM cells WHERE terrain = 'grove' ORDER BY abs(q) + abs(r) LIMIT 1")).rows[0];
  });

  afterAll(async () => {
    await database.close();
  });

  beforeEach(() => {
    clock = createFakeClock('2026-12-08T12:00:00Z');
    activity = createActivityService({ database, clock, rngFor: () => zeroRng });
    combat = createCombatService({ database, clock, rng: zeroRng });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: {
        ...BACKGROUND_NOOP, // сводки, вдохновение, сезоны — в своих тестах
        [activity.ACTIVITY_EVENT]: activity.handleActivityEvent,
        [combat.TURN_EVENT]: combat.handleTurnEvent,
        [combat.REVIVE_EVENT]: combat.handleReviveEvent
      }
    });
  });

  let nextUser = 5000;
  async function slimeAt(cell) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cell.q, cell.r]);
    return players.getSlime(database, slime.id);
  }

  test('ремесло снаряжения: топор с прочностью и подписью; надеть — ускоряет рубку и изнашивается', async () => {
    const slime = await slimeAt(grove);
    await items.addToInventory(database, slime.id, { typeKey: 'stone', quantity: 2 });
    await items.addToInventory(database, slime.id, { typeKey: 'wood', quantity: 2 });
    await activity.startCraft(slime.id, 'stone_axe');
    clock.advance(HOUR);
    await scheduler.runOnce();
    const axe = (await items.listInventory(database, slime.id)).find((i) => i.type_key === 'stone_axe');
    expect(Number(axe.durability)).toBe(GEAR.stone_axe.durability);
    expect(axe.maker_name).toBe(slime.name);
    // Снаряжение — «смастерил», а не «приготовил» (баг 2026-12-08: «Пахнет… съедобно!» про дубину).
    const { rows: msg } = await database.query(
      "SELECT payload->>'key' AS key FROM outbox WHERE payload->'keys'->>'item' = 'item.stone_axe' ORDER BY id DESC LIMIT 1"
    );
    expect(msg[0].key).toBe('craft.made');

    const without = await activity.startGather(slime.id, 'wood');
    await activity.stop(slime.id);
    await database.transaction((db) => items.equip(db, slime.id, axe.id, 'tool'));
    const withAxe = await activity.startGather(slime.id, 'wood');
    expect(withAxe.minutes).toBeCloseTo(without.minutes / 2);
    clock.advance(HOUR);
    await scheduler.runOnce();
    const [worn] = await items.listEquipped(database, slime.id);
    expect(worn.durability).toBe(GEAR.stone_axe.durability - 1);
  });

  test('охота на лугу стартовой зоны: бой по раундам до победы, добыча и практика', async () => {
    const slime = await slimeAt(meadow);
    const started = await combat.startHunt(slime.id);
    expect(started.activity.type).toBe('fight');
    // «Стоп» бой не прерывает.
    expect(await activity.stop(slime.id)).toBe(false);

    let result;
    for (let i = 0; i < COMBAT.maxRounds; i++) {
      // Повадка известна (rng = 0): бьём тем, что её побеждает.
      const s = await players.getSlime(database, slime.id);
      const habit = require('../../src/constants/monsters').MONSTERS[s.activity.monster].habit;
      const counter = Object.keys(COMBAT.beats).find((a) => COMBAT.beats[a] === habit);
      result = await combat.act(slime.id, counter);
      if (result.outcome !== 'continue') break;
    }
    expect(result.outcome).toBe('win');
    const after = await players.getSlime(database, slime.id);
    expect(after.activity).toBeNull();
    expect((await items.getSkill(database, slime.id, 'hunting')).practice).toBeGreaterThan(0);
    expect(result.loot.length).toBeGreaterThan(0);
  });

  async function winHunt(slime) {
    await combat.startHunt(slime.id);
    let result;
    for (let i = 0; i < COMBAT.maxRounds; i++) {
      const s = await players.getSlime(database, slime.id);
      const habit = require('../../src/constants/monsters').MONSTERS[s.activity.monster].habit;
      const counter = Object.keys(COMBAT.beats).find((a) => COMBAT.beats[a] === habit);
      result = await combat.act(slime.id, counter);
      if (result.outcome !== 'continue') break;
    }
    return result;
  }

  test('дичь — запас: победа забирает единицу, выбили — вожак стаи и охоты нет; мало дичи — зверя не найти', async () => {
    const reserves = require('../../src/repositories/reserves');
    const cell = await world.getCellInfo(database, meadow.q, meadow.r);
    const slime = await slimeAt(meadow);
    // Последний зверь (запас 1 из 1 — ещё «много»): победа выбивает дичь.
    await reserves.lockReserve(database, cell.territory_id, 'game');
    await database.query("UPDATE territory_reserves SET amount = 1, max = 1 WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
    expect((await winHunt(slime)).outcome).toBe('win');
    const bosses = await reserves.listAliveBosses(database, cell.territory_id);
    expect(bosses.find((b) => b.resource === 'game')).toMatchObject({ boss_key: 'pack_leader_young' });
    await expect(combat.startHunt(slime.id)).rejects.toMatchObject({ code: 'depleted' });
    const keys = (await database.query("SELECT payload->>'key' AS k FROM outbox")).rows.map((r) => r.k);
    expect(keys).toContain('hunt.depleted');

    // Мало дичи (1 из 100, rng = 0) — зверя не нашли.
    await database.query("UPDATE raid_bosses SET defeated_at = now() WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
    await database.query("UPDATE territory_reserves SET amount = 1, max = 100 WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
    await expect(combat.startHunt(slime.id)).rejects.toMatchObject({ code: 'no_game_found' });
    await database.query("DELETE FROM territory_reserves WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
  });

  test('дефицит при сборе: мало ягод — дольше искать', async () => {
    const reserves = require('../../src/repositories/reserves');
    const cell = await world.getCellInfo(database, meadow.q, meadow.r);
    const a = await slimeAt(meadow);
    await activity.startGather(a.id, 'berries');
    const plenty = (await players.getSlime(database, a.id)).activity;
    await activity.stop(a.id);
    await database.query("UPDATE territory_reserves SET amount = 5 WHERE territory_id = $1 AND resource = 'berries'", [cell.territory_id]);
    await activity.startGather(a.id, 'berries');
    const low = (await players.getSlime(database, a.id)).activity;
    expect(low.minutes).toBeCloseTo(plenty.minutes * 1.6);
    expect(low.scarceFail).toBe(0.25);
    await activity.stop(a.id);
    await database.query("DELETE FROM territory_reserves WHERE territory_id = $1 AND resource = 'berries'", [cell.territory_id]);
  });

  test('таймаут хода: worker сам защищается и присылает сообщение боя', async () => {
    const slime = await slimeAt(meadow);
    await combat.startHunt(slime.id);
    clock.advance((COMBAT.manualTurnSeconds + 1) * 1000);
    await scheduler.runOnce();
    const s = await players.getSlime(database, slime.id);
    if (s.activity) {
      expect(s.activity.round).toBe(2);
      expect(s.activity.last.slimeAction).toBe('block');
    }
    const { rows } = await database.query(
      "SELECT kind, payload FROM outbox WHERE kind = 'fight' ORDER BY id DESC LIMIT 1"
    );
    expect(rows[0].payload.key).toBe('fight.timeout');
  });

  test('гибель: штраф ресурсов, состояние dead, воскрешение в центре стартовой зоны', async () => {
    const slime = await slimeAt(meadow);
    await items.addToInventory(database, slime.id, { typeKey: 'berries', quantity: 10 });
    await combat.startHunt(slime.id);
    await players.updateSlimeNeeds(database, slime.id, { hp: 1, hp_at: clock.now() });
    // Бьём проигрывающим повадке действием, чтобы гарантированно получить урон.
    const s = await players.getSlime(database, slime.id);
    const habit = require('../../src/constants/monsters').MONSTERS[s.activity.monster].habit;
    const losing = COMBAT.beats[habit];
    const res = await combat.act(slime.id, losing);
    expect(res.outcome).toBe('dead');
    // Что именно потеряно — в результате боя и в его тексте.
    expect(res.lost).toEqual([{ typeKey: 'berries', quantity: 2 }]);
    const { renderFight } = require('../../src/handlers/fight-view');
    const { translate } = require('../../src/locales');
    const view = renderFight((k, p) => translate('ru', k, p), { ...res, name: 'T' });
    expect(view.text).toContain('🎒 Потеряно: 🫐 Ягоды ×2');

    const dead = await players.getSlime(database, slime.id);
    expect(dead.state).toBe('dead');
    expect((await items.countByType(database, slime.id)).berries).toBe(8);
    await expect(activity.startGather(slime.id, 'berries')).rejects.toMatchObject({ code: 'dead' });

    clock.advance(HOUR);
    await scheduler.runOnce();
    const alive = await players.getSlime(database, slime.id);
    expect(alive.state).toBe('alive');
    const spawn = await world.getSpawnCell(database);
    expect({ q: alive.q, r: alive.r }).toEqual(spawn);
    expect(Number(alive.hp)).toBeGreaterThan(0);
  });

  test('на клетке без монстров охотиться нельзя', async () => {
    const slime = await slimeAt(grove);
    await expect(combat.startHunt(slime.id)).rejects.toMatchObject({ code: 'no_monsters' });
  });
});
