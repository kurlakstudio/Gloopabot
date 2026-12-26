// Интеграция слоя 9c: наука страны (техдизайн слоя 9, §4). Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createScheduler } = require('../../src/worker/scheduler');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerBuildingHandlers } = require('../../src/handlers/building-handlers');
const { registerRealmHandlers } = require('../../src/handlers/realm-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const knowledge = require('../../src/services/knowledgeService');
const realmService = require('../../src/services/realmService');
const houseService = require('../../src/services/houseService');
const landService = require('../../src/services/landService');
const war = require('../../src/services/warService');
const behavior = require('../../src/sim/behavior');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { BUILDINGS, LAND } = require('../../src/constants/buildings');
const { SCIENCE } = require('../../src/constants/science');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
// Наборы проверяют работу построек на переработке (GDD §3.9.4, 2026-12-14) — закладываем их здесь.
const { enablePausedBuildings } = require('../utils/paused-buildings');
enablePausedBuildings();
const MIN = 60 * 1000;
const zeroRng = { next: () => 0 };

describeDb('слой 9c: наука страны (PostgreSQL)', () => {
  let clock;
  let activity;
  let scheduler;
  let cells; // клетки одной территории
  let target;
  let R; // правитель с библиотекой
  let lib;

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
        WHERE NOT t.is_starter_zone AND c2.terrain IN ('field', 'meadow') GROUP BY c2.territory_id HAVING count(*) >= 6 ORDER BY c2.territory_id LIMIT 1)
      AND c.terrain IN ('field', 'meadow') ORDER BY c.q, c.r`);
    cells = rows;
    target = rows[0].territory_id;
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  beforeEach(async () => {
    clock = createFakeClock(NEUTRAL_TIME);
    activity = createActivityService({ database, clock, rngFor: () => zeroRng });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, 'slime.think': async () => 'done' }
    });
    await database.query('DELETE FROM outbox');
  });

  let nextUser = 12000;
  async function newHouse(cell = cells[0]) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cell.q, cell.r]);
    return { slime: { ...(await players.getSlime(database, slime.id)), userId: nextUser }, houseId: slime.house_id, userId: nextUser };
  }
  const tx = (fn) => database.transaction(fn);
  const reload = async (s) => ({ ...(await players.getSlime(database, s.id)), userId: s.userId });
  async function built(kind, cell, houseId) {
    const b = await land.createBuilding(database, { territoryId: cell.territory_id, q: cell.q, r: cell.r, kind, houseId });
    await land.setStatus(database, b.id, 'active', { completedAt: clock.now(), durability: BUILDINGS[kind].durability });
    return land.getBuilding(database, b.id);
  }
  const grant = (rulerId, key, by = rulerId) => database.query(
    'INSERT INTO realm_knowledge (ruler_house_id, knowledge, opened_by_house_id, at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
    [rulerId, key, by, clock.now()]
  );
  async function research(slime) {
    await activity.startResearch(slime.id);
    clock.advance(SCIENCE.research.minutes * MIN + MIN);
    while (await scheduler.runOnce()) { /* дело исследования */ }
  }

  test('библиотека: владелец выбирает знание, слаймы исследуют, знание открывается стране', async () => {
    R = await newHouse(cells[0]);
    await land.setOwner(database, target, R.houseId, clock.now());
    lib = await built('library', cells[0], R.houseId);
    await expect(activity.startResearch(R.slime.id)).rejects.toMatchObject({ code: 'no_target' });

    const stranger = await newHouse(cells[0]);
    await expect(tx((db) => knowledge.setTarget(db, stranger.houseId, lib.id, 'tax_law'))).rejects.toMatchObject({ code: 'not_owner' });
    await expect(tx((db) => knowledge.setTarget(db, R.houseId, lib.id, 'complex_behavior'))).rejects.toMatchObject({ code: 'locked' });
    await tx((db) => knowledge.setTarget(db, R.houseId, lib.id, 'tax_law'));

    // Практика 0 — 1 очко; любой слайм на клетке исследует для страны владельца.
    await research(stranger.slime);
    expect(await knowledge.progressOf(database, R.houseId)).toEqual({ tax_law: 1 });
    expect(await knowledge.progressOf(database, stranger.houseId)).toEqual({});
    expect((await items.getSkill(database, stranger.slime.id, 'scholarship')).practice).toBeGreaterThan(0);
    const msgs = (await database.query('SELECT payload FROM outbox')).rows.map((r) => r.payload);
    expect(msgs.some((p) => p.key === 'science.research_done' || JSON.stringify(p).includes('science.research_done'))).toBe(true);

    // Практика 600 — 1 + 30 очков: 31 ≥ 30, знание открыто, цель библиотеки сброшена.
    await items.saveSkill(database, R.slime.id, 'scholarship', { practice: 600, manual_successes: 0 }, clock.now());
    await research(R.slime);
    const known = await knowledge.knownOf(database, R.houseId);
    expect(known.map((k) => k.knowledge)).toEqual(['tax_law']);
    expect(known[0].opened_by_house_id).toBe(R.houseId);
    expect((await land.getBuilding(database, lib.id)).state?.target).toBeUndefined();
    await expect(tx((db) => knowledge.setTarget(db, R.houseId, lib.id, 'tax_law'))).rejects.toMatchObject({ code: 'known' });
    expect(await knowledge.available(database, R.houseId)).toContain('complex_behavior');

    // Налоговое право: вассалу можно 30 %.
    const v = await newHouse(cells[1]);
    await database.query('UPDATE houses SET liege_house_id = $2 WHERE id = $1', [v.houseId, R.houseId]);
    await tx((db) => realmService.setTax(db, R.houseId, v.houseId, 30));
    const other = await newHouse(cells[1]);
    const ov = await newHouse(cells[1]);
    await database.query('UPDATE houses SET liege_house_id = $2 WHERE id = $1', [ov.houseId, other.houseId]);
    await expect(tx((db) => realmService.setTax(db, other.houseId, ov.houseId, 25))).rejects.toMatchObject({ code: 'bad_rate' });
    await database.query('UPDATE houses SET liege_house_id = NULL WHERE id = ANY($1)', [[v.houseId, ov.houseId]]);
  });

  test('знания действуют: поведение, склад, застройка, бронза, мастерство, завоевание', async () => {
    const S = await newHouse(cells[2]);
    const sk = await items.listSkills(database, S.slime.id);
    const base = behavior.behaviorLimits(sk);
    expect(await knowledge.behaviorBonus(database, S.houseId)).toBeNull();
    await grant(S.houseId, 'complex_behavior');
    expect(behavior.behaviorLimits(sk, await knowledge.behaviorBonus(database, S.houseId)))
      .toEqual({ scenarios: base.scenarios + 1, steps: base.steps + 2 });

    // Склад: 60 мест, с «Большим складом» — 90.
    const st = await built('storage', cells[1], R.houseId);
    expect(await houseService.storageSlots(database, st)).toBe(BUILDINGS.storage.storage.slots);
    await grant(R.houseId, 'big_storage');
    expect(await houseService.storageSlots(database, st)).toBe(90);

    // Лимит построек снят (GDD §3.9.1): сверх «усадьба + 3» можно и без знания «Застройка».
    await database.query('DELETE FROM buildings WHERE id = $1', [st.id]);
    for (const c of cells.slice(1, LAND.extraBuildings)) await built('storage', c, R.houseId);
    const free = cells[LAND.extraBuildings];
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [R.slime.id, free.q, free.r]);
    await tx(async (db) => landService.startSite(db, await players.getSlime(db, R.slime.id), 'tavern'));
    await database.query("DELETE FROM buildings WHERE territory_id = $1 AND kind IN ('storage', 'tavern')", [target]);

    // Медное литьё: рецепт медного меча закрыт без знания.
    await items.addToInventory(database, S.slime.id, { typeKey: 'copper_ingot', quantity: 4 }); // меч — 2 медных слитка
    await expect(activity.startCraft(S.slime.id, 'copper_sword')).rejects.toMatchObject({ code: 'need_knowledge' });
    await grant(S.houseId, 'copper_casting');
    // Меч куётся где угодно; кузница бонуса ремеслу не даёт (GDD §3.9.9, 2026-12-26).
    await activity.startCraft(S.slime.id, 'copper_sword');
    expect((await players.getSlime(database, S.slime.id)).activity.qualityBonus).toBe(0);
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [S.slime.id]);
    await database.query("DELETE FROM scheduled_events WHERE type = 'slime.activity'");
    // Мастерство страны владельца кожевни — +2 к качеству.
    await items.addToInventory(database, S.slime.id, { typeKey: 'hide', quantity: 6 });
    const tannery = await built('tannery', cells[2], R.houseId);
    await activity.startCraft(S.slime.id, 'hide_armor');
    expect((await players.getSlime(database, S.slime.id)).activity.qualityBonus).toBe(1);
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [S.slime.id]);
    await database.query("DELETE FROM scheduled_events WHERE type = 'slime.activity'");
    await grant(R.houseId, 'mastery');
    await activity.startCraft(S.slime.id, 'hide_armor');
    expect((await players.getSlime(database, S.slime.id)).activity.qualityBonus).toBe(SCIENCE.effects.masteryQuality);
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [S.slime.id]);
    await database.query("DELETE FROM scheduled_events WHERE type = 'slime.activity'");
    await database.query('DELETE FROM buildings WHERE id = $1', [tannery.id]);

    // Завоевание: повод против соседа по границе.
    const { rows: [nb] } = await database.query(
      `SELECT DISTINCT c2.territory_id FROM cells c1 JOIN cells c2 ON (c2.q - c1.q, c2.r - c1.r) IN ((1,0),(1,-1),(0,-1),(-1,0),(-1,1),(0,1))
        WHERE c1.territory_id = $1 AND c2.territory_id IS NOT NULL AND c2.territory_id <> $1 LIMIT 1`, [target]
    );
    const N = await newHouse(cells[3]);
    await land.setOwner(database, nb.territory_id, N.houseId, clock.now());
    const conquest = async () => (await war.availableCasus(database, R.houseId)).some((c) => c.casus === 'conquest' && c.againstHouseId === N.houseId);
    expect(await conquest()).toBe(false);
    await grant(R.houseId, 'conquest');
    expect(await conquest()).toBe(true);
    await land.setOwner(database, nb.territory_id, null, clock.now());

    // Укрепления: удар осады по усадьбе страны — ×2/3 (20 → 13).
    const manor = await built('manor', cells[5], R.houseId);
    const { rows: [w] } = await database.query(
      `INSERT INTO wars (attacker_house_id, defender_house_id, casus, target_territory_id, last_presence_at, started_at)
       VALUES ($1, $2, 'conquest', $3, $4, $4) RETURNING *`, [N.houseId, R.houseId, target, clock.now()]
    );
    expect((await tx((db) => war.siegeHit(db, w, 0, clock.now()))).damage).toBe(20);
    await grant(R.houseId, 'fortifications');
    expect((await tx((db) => war.siegeHit(db, w, 0, clock.now()))).damage).toBe(Math.round(20 * SCIENCE.effects.fortificationsFactor));
    await database.query("UPDATE wars SET status = 'ended' WHERE id = $1", [w.id]);
    await database.query('DELETE FROM buildings WHERE id = $1', [manor.id]);
    await database.query("DELETE FROM realm_knowledge WHERE ruler_house_id = $1 AND knowledge = 'fortifications'", [R.houseId]);
  });

  test('судьба знаний: присяга сливает, мятежник уносит своё, распад — копии, разрушенная библиотека теряет четверть', async () => {
    const V = await newHouse(cells[4]);
    await grant(V.houseId, 'fortifications', V.houseId);
    await database.query("INSERT INTO realm_research (ruler_house_id, knowledge, points) VALUES ($1, 'mastery', 5)", [V.houseId]);
    const inv = await tx((db) => realmService.propose(db, V.houseId, R.houseId, 'oath'));
    await tx((db) => realmService.respond(db, R.houseId, inv.id, true));
    expect(await knowledge.has(database, V.houseId, 'fortifications')).toBe(true);
    expect(await knowledge.has(database, R.houseId, 'fortifications')).toBe(true);
    expect((await database.query('SELECT 1 FROM realm_knowledge WHERE ruler_house_id = $1', [V.houseId])).rows).toHaveLength(0);
    // Вассал знает то же, что страна: «Налоговое право» от правителя.
    expect(await knowledge.has(database, V.houseId, 'tax_law')).toBe(true);

    // Мятеж удался — у мятежника копии того, что открыл он сам.
    await tx((db) => knowledge.rebelCopies(db, V.houseId, R.houseId));
    await database.query('UPDATE houses SET liege_house_id = NULL WHERE id = $1', [V.houseId]);
    expect((await knowledge.knownOf(database, V.houseId)).map((k) => k.knowledge)).toEqual(['fortifications']);
    expect(await knowledge.has(database, R.houseId, 'fortifications')).toBe(true); // у страны остаётся

    // Распад: прямые вассалы получают копии всех знаний.
    const W = await newHouse(cells[4]);
    await database.query('UPDATE houses SET liege_house_id = $2 WHERE id = $1', [W.houseId, R.houseId]);
    await tx((db) => knowledge.collapseCopies(db, R.houseId, [W.houseId]));
    await database.query('UPDATE houses SET liege_house_id = NULL WHERE id = $1', [W.houseId]);
    expect((await knowledge.knownOf(database, W.houseId)).length).toBe((await knowledge.knownOf(database, R.houseId)).length);

    // Библиотека разрушена — очки её исследования ×0.75.
    await tx((db) => knowledge.setTarget(db, R.houseId, lib.id, 'complex_behavior'));
    await database.query("INSERT INTO realm_research (ruler_house_id, knowledge, points) VALUES ($1, 'complex_behavior', 40)", [R.houseId]);
    await tx(async (db) => knowledge.libraryDestroyed(db, await land.getBuilding(db, lib.id)));
    expect((await knowledge.progressOf(database, R.houseId)).complex_behavior).toBe(30);
  });

  test('экраны: 📚 Наука страны и библиотека', async () => {
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    registerRealmHandlers(bot, { database, currentSlime: async () => null });
    await database.query('UPDATE slimes SET q = $2, r = $3, activity = NULL WHERE id = $1', [R.slime.id, cells[0].q, cells[0].r]);
    const ctx = createCtx(R.userId);
    await bot.sendCallback(ctx, 'rl:o');
    expect(buttons(ctx.out.edits[0].extra)).toContain('rl:sc');
    await bot.sendCallback(ctx, 'rl:sc');
    expect(ctx.out.edits[1].text).toContain('Наука страны');
    expect(ctx.out.edits[1].text).toContain('Налоговое право');

    await bot.sendCallback(ctx, `h:bd:${lib.id}`);
    const libScreen = ctx.out.edits[ctx.out.edits.length - 1];
    expect(libScreen.text).toContain('Сложное поведение');
    expect(buttons(libScreen.extra)).toEqual(expect.arrayContaining([`lib:t:${lib.id}`, `lib:r:${lib.id}`]));
    await bot.sendCallback(ctx, `lib:t:${lib.id}`);
    expect(buttons(ctx.out.edits[ctx.out.edits.length - 1].extra)).toContain(`lib:s:${lib.id}:complex_behavior`);
    await bot.sendCallback(ctx, `lib:r:${lib.id}`);
    expect((await reload(R.slime)).activity).toMatchObject({ type: 'research', target: 'complex_behavior' });
  });
});
