// Интеграция слоя 9d-2: руины-данжи (техдизайн слоя 9, §5.5). Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createCombatService } = require('../../src/services/combatService');
const { ensurePlayer } = require('../../src/services/playerService');
const ruins = require('../../src/services/ruinsService');
const landService = require('../../src/services/landService');
const { renderMessage } = require('../../src/worker/sender');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const reserves = require('../../src/repositories/reserves');
const world = require('../../src/repositories/world');
const { BUILDINGS } = require('../../src/constants/buildings');
const { RUINS } = require('../../src/constants/ruins');
const { NEUTRAL_TIME } = require('../utils/world-time');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describeDb('слой 9d-2: руины-данжи (PostgreSQL)', () => {
  let clock;
  let cells;
  let target;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.INSPIRATION_MODE = 'test';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, slime_perks, quest_mastery, quests, pvp_fights, outlaws, casus_belli,
      war_calls, war_participants, wars, alliances, party_invites, party_members, parties, auction_lots, titles, realm_invites,
      realm_knowledge, realm_research, outbox, journal_entries, world_firsts, payments, inspiration_activations, trades,
      market_accounts, market_lots, shelters, site_contributions, buildings, raid_damage, raid_bosses, territory_reserves,
      slimes, houses, scheduled_events, cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    const { rows } = await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c WHERE c.territory_id =
      (SELECT c2.territory_id FROM cells c2 JOIN territories t ON t.id = c2.territory_id
        WHERE NOT t.is_starter_zone AND c2.terrain IN ('field', 'meadow') GROUP BY c2.territory_id HAVING count(*) >= 4 ORDER BY c2.territory_id LIMIT 1)
      AND c.terrain IN ('field', 'meadow') ORDER BY c.q, c.r`);
    cells = rows;
    target = rows[0].territory_id;
    clock = createFakeClock(NEUTRAL_TIME);
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  let nextUser = 14000;
  async function newHouse(cell = cells[0]) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cell.q, cell.r]);
    return { slime: await players.getSlime(database, slime.id), houseId: slime.house_id, userId: nextUser };
  }
  const tx = (fn) => database.transaction(fn);
  async function built(kind, cell, houseId) {
    const b = await land.createBuilding(database, { territoryId: cell.territory_id, q: cell.q, r: cell.r, kind, houseId });
    await land.setStatus(database, b.id, 'active', { completedAt: clock.now(), durability: BUILDINGS[kind].durability });
    return land.getBuilding(database, b.id);
  }
  /** Род теряет землю: срок закрепления истёк (общий путь утраты — unclaim). */
  async function lose(houseId) {
    await land.setOwner(database, target, houseId, clock.now());
    await database.query('UPDATE territories SET hold_until = $2 WHERE id = $1', [target, clock.now()]);
    await tx((db) => landService.checkLand(db, clock.now()));
  }
  const statuses = async () => (await database.query(
    "SELECT kind, status FROM buildings WHERE territory_id = $1 AND status NOT IN ('cancelled') ORDER BY id", [target]
  )).rows;

  test('земля ничья — постройки заброшены; занявший за 7 дней получает чистую землю', async () => {
    const A = await newHouse(cells[0]);
    await built('manor', cells[0], A.houseId);
    const st = await built('storage', cells[1], A.houseId);
    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('wood', 40, 'storage', $1)", [st.id]);
    await lose(A.houseId);
    expect((await statuses()).map((b) => b.status)).toEqual(['abandoned', 'abandoned']);
    clock.advance(3 * DAY);
    expect(await tx((db) => ruins.checkRuins(db, clock.now()))).toBe(0);

    // Другой род занимает землю — руины рушатся, склад пуст.
    const B = await newHouse(cells[2]);
    const site = await tx((db) => landService.startSite(db, B.slime, 'manor'));
    await tx(async (db) => landService.completeBuilding(db, await land.getBuilding(db, site.id), clock.now()));
    expect((await statuses()).map((b) => b.status)).toEqual(['ruined', 'ruined', 'active']);
    expect((await database.query("SELECT 1 FROM items WHERE container_type = 'storage' AND container_id = $1", [st.id])).rows).toHaveLength(0);
  });

  test('7 дней без хозяина — данж: страж руин, усадьбу не заложить; страж повержен — лут по доле урона', async () => {
    const [manor] = (await land.listBuildings(database, target)).filter((b) => b.kind === 'manor');
    const st = await built('storage', cells[3], manor.house_id);
    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('stone', 30, 'storage', $1)", [st.id]);
    await lose(manor.house_id);
    clock.advance(RUINS.days * DAY + HOUR);
    expect(await tx((db) => ruins.checkRuins(db, clock.now()))).toBe(1);
    const boss = await ruins.guardianOf(database, target);
    expect(boss).toMatchObject({ boss_key: 'ruin_guardian', max_hp: 150 * 2 + 150 });

    const C = await newHouse(cells[2]);
    await expect(tx((db) => landService.startSite(db, C.slime, 'manor'))).rejects.toMatchObject({ code: 'dungeon' });

    // Бой: двое бьют стража; добивает тот, кто бьёт вторым.
    const combat = createCombatService({ database, clock, rng: { next: () => 0 } });
    const D = await newHouse(cells[2]);
    await reserves.hitBoss(database, boss.id, C.slime.id, 300);
    await database.query('UPDATE raid_bosses SET hp = 1 WHERE id = $1', [boss.id]);
    await combat.startRaid(D.slime.id, boss.id);
    let res;
    for (let i = 0; i < 10; i++) {
      res = await combat.act(D.slime.id, 'melee');
      if (res.outcome !== 'continue') break;
    }
    expect(res.outcome).toBe('win');
    // Пул: камень 30 + 5 медных × 2 постройки; C нанёс почти всё.
    const cGot = await items.countByType(database, C.slime.id);
    const dGot = await items.countByType(database, D.slime.id);
    // Что не влезло в сумку (камень тяжёлый) — в запас рода; ничего не пропало.
    const total = async (type) => Number((await database.query(
      "SELECT COALESCE(sum(quantity), 0) AS n FROM items WHERE type_key = $1 AND container_type <> 'storage'", [type]
    )).rows[0].n);
    expect(await total('stone')).toBe(30);
    expect(await total('coin_copper')).toBe(10);
    expect(cGot.stone).toBeGreaterThan(0);
    // Доля C (урон 300 из 301) — почти весь лут.
    const share = async (id) => (await database.query("SELECT params FROM journal_entries WHERE type = 'ruins.win' AND slime_id = $1", [id]))
      .rows[0].params.loot.reduce((n, l) => n + l.quantity, 0);
    expect(await share(C.slime.id)).toBeGreaterThan(await share(D.slime.id));
    expect(dGot).toBeDefined();
    expect(res.loot).toEqual(expect.any(Array));
    expect((await statuses()).filter((b) => b.status === 'abandoned')).toHaveLength(0);
    expect(await ruins.guardianOf(database, target)).toBeNull();
    const msg = (await database.query("SELECT payload FROM outbox WHERE payload->>'key' = 'ruins.victory' LIMIT 1")).rows[0].payload;
    expect(renderMessage(msg, 'ru')).toContain('Камень');

    // Земля свободна — усадьбу можно заложить.
    await tx(async (db) => landService.startSite(db, await players.getSlime(db, C.slime.id), 'manor'));
  });

  test('делёж лута: пропорционально урону, остаток — нанёсшему больше всех', () => {
    const got = ruins.splitLoot({ stone: 10, coin_copper: 3 }, [{ slime_id: 1, damage: 200 }, { slime_id: 2, damage: 100 }]);
    expect(got.get(1)).toEqual([{ typeKey: 'stone', quantity: 7 }, { typeKey: 'coin_copper', quantity: 2 }]);
    expect(got.get(2)).toEqual([{ typeKey: 'stone', quantity: 3 }, { typeKey: 'coin_copper', quantity: 1 }]);
    expect(ruins.guardianHp([{ kind: 'manor' }, { kind: 'storage' }, { kind: 'town_hall' }])).toBe(750);
  });
});
