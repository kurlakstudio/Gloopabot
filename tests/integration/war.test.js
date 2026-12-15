// Интеграция слоя 9b: отряды и война (техдизайн слоя 9, §3). Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createCombatService } = require('../../src/services/combatService');
const { createPvpService } = require('../../src/services/pvpService');
const { createScheduler } = require('../../src/worker/scheduler');
const { registerWarHandlers } = require('../../src/handlers/war-handlers');
const { registerPartyHandlers } = require('../../src/handlers/party-handlers');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const party = require('../../src/services/partyService');
const war = require('../../src/services/warService');
const landService = require('../../src/services/landService');
const questService = require('../../src/services/questService');
const behavior = require('../../src/sim/behavior');
const land = require('../../src/repositories/land');
const realm = require('../../src/repositories/realm');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { BUILDINGS } = require('../../src/constants/buildings');
const { translate } = require('../../src/locales');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const zeroRng = { next: () => 0 };

describeDb('слой 9b: отряды и война (PostgreSQL)', () => {
  let clock;
  let activity;
  let movement;
  let pvp;
  let scheduler;
  let target; // территория-цель: клетки и усадьба защитника
  let cells;
  let A; let D; // нападающий и защитник

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.INSPIRATION_MODE = 'test';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, slime_perks, quest_mastery, quests, pvp_fights, outlaws, casus_belli,
      war_calls, war_participants, wars, alliances, party_invites, party_members, parties, auction_lots, titles, realm_invites,
      outbox, journal_entries, world_firsts, payments, inspiration_activations, trades, market_accounts, market_lots, shelters,
      site_contributions, buildings, raid_damage, raid_bosses, territory_reserves, slimes, houses, scheduled_events, cells,
      territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    const { rows } = await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c WHERE c.territory_id =
      (SELECT c2.territory_id FROM cells c2 JOIN territories t ON t.id = c2.territory_id
        WHERE NOT t.is_starter_zone AND c2.terrain IN ('field', 'meadow') GROUP BY c2.territory_id HAVING count(*) >= 3 ORDER BY c2.territory_id LIMIT 1)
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
    movement = createMovementService({ database, clock });
    const combat = createCombatService({ database, clock, rng: zeroRng });
    pvp = createPvpService({ database, clock, activity, combat, rng: zeroRng });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, [movement.STEP_EVENT]: movement.handleStepEvent,
        [war.TICK_EVENT]: (db, e) => war.handleTickEvent(db, e, clock.now()), 'slime.think': async () => 'done', [pvp.TURN_EVENT]: pvp.handleTurnEvent }
    });
    await database.query('DELETE FROM outbox');
  });

  let nextUser = 11000;
  async function newHouse(cell = cells[0]) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cell.q, cell.r]);
    return { slime: { ...(await players.getSlime(database, slime.id)), userId: nextUser }, houseId: slime.house_id, userId: nextUser };
  }
  const tx = (fn) => database.transaction(fn);
  /** Клетка далеко от цели — «увести» слайма с поля боя. */
  const farCell = async () => (await database.query('SELECT q, r FROM cells WHERE territory_id <> $1 AND terrain = $2 ORDER BY q DESC, r DESC LIMIT 1', [target, 'field'])).rows[0];
  const reload = async (s) => ({ ...(await players.getSlime(database, s.id)), userId: s.userId });
  async function built(kind, cell, houseId) {
    const b = await land.createBuilding(database, { territoryId: cell.territory_id, q: cell.q, r: cell.r, kind, houseId });
    await land.setStatus(database, b.id, 'active', { completedAt: clock.now(), durability: BUILDINGS[kind].durability });
    return land.getBuilding(database, b.id);
  }
  async function fundWar(houseId, cell, coins) {
    const st = await built('storage', cell, houseId);
    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('coin_copper', $2, 'storage', $1)", [st.id, coins]);
    return st;
  }

  test('отряд: приглашение другого рода, командир ведёт, охранник принимает бой', async () => {
    const lead = await newHouse(cells[1]);
    const mate = await newHouse(cells[1]);
    await tx((db) => party.invite(db, lead.slime, mate.slime.id));
    const [inv] = await party.pendingForHouse(database, mate.houseId);
    await tx((db) => party.respond(db, mate.houseId, inv.id, true));
    expect((await party.membersOf(database, inv.party_id)).map((m) => m.slime_id).sort()).toEqual([lead.slime.id, mate.slime.id].sort());

    await movement.startMove(lead.slime.id, cells[2]);
    expect((await players.getSlime(database, mate.slime.id)).activity).toMatchObject({ type: 'move', target: { q: cells[2].q, r: cells[2].r } });
    await movement.stop(lead.slime.id);
    await movement.stop(mate.slime.id);

    await tx((db) => party.toggleGuard(db, mate.slime));
    const bandit = await newHouse(cells[1]);
    await pvp.attack(bandit.slime.id, lead.slime.id);
    expect((await players.getSlime(database, mate.slime.id)).activity).toMatchObject({ type: 'pvp', opponent: bandit.slime.name });
    expect((await players.getSlime(database, lead.slime.id)).activity).toBeNull();
    expect((await items.getSkill(database, mate.slime.id, 'guarding')).practice).toBeGreaterThan(0);
    await tx((db) => party.leave(db, lead.slime));
    expect(await party.membershipOf(database, mate.slime.id)).toBeNull();
  });

  test('объявить войну: нужен повод и деньги на первый день; вассалы призваны', async () => {
    D = await newHouse(cells[0]);
    A = await newHouse(cells[1]);
    await land.setOwner(database, target, D.houseId, clock.now());
    await built('manor', cells[0], D.houseId);
    await expect(tx((db) => war.declare(db, A.houseId, { casus: 'banditry', defenderId: D.houseId, territoryId: target }, clock.now())))
      .rejects.toMatchObject({ code: 'no_casus' });
    await database.query("INSERT INTO casus_belli (house_id, against_house_id, reason) VALUES ($1, $2, 'banditry')", [A.houseId, D.houseId]);
    await expect(tx((db) => war.declare(db, A.houseId, { casus: 'banditry', defenderId: D.houseId, territoryId: target }, clock.now())))
      .rejects.toMatchObject({ code: 'no_money' });
    const other = (await database.query('SELECT q, r, territory_id FROM cells WHERE territory_id <> $1 AND terrain = $2 LIMIT 1', [target, 'field'])).rows[0];
    await land.setOwner(database, other.territory_id, A.houseId, clock.now());
    await fundWar(A.houseId, other, 100);
    const vassal = await newHouse(cells[2]);
    await database.query('UPDATE houses SET liege_house_id = $2 WHERE id = $1', [vassal.houseId, A.houseId]);
    const w = await tx((db) => war.declare(db, A.houseId, { casus: 'banditry', defenderId: D.houseId, territoryId: target }, clock.now()));
    expect(w.day).toBe(1);
    expect((await war.pendingCalls(database, vassal.houseId))[0]).toMatchObject({ kind: 'vassal', side: 'attacker' });
    await expect(tx((db) => war.declare(db, A.houseId, { casus: 'banditry', defenderId: D.houseId, territoryId: target }, clock.now())))
      .rejects.toMatchObject({ code: 'no_casus' }); // повод использован

    // Вассал не пришёл за сутки — у господина повод «неуплата службы».
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [A.slime.id, cells[1].q, cells[1].r]);
    clock.advance(25 * HOUR);
    await scheduler.runOnce();
    while (await scheduler.runOnce()) { /* тики */ }
    expect((await war.availableCasus(database, A.houseId)).some((c) => c.casus === 'service' && c.againstHouseId === vassal.houseId)).toBe(true);
    expect((await war.getWar(database, w.id)).day).toBe(2); // оплачен второй день
  });

  test('осада: при защитниках срывается; без них — удары; усадьба пала — земля нападающему на срок закрепления', async () => {
    const [w] = await war.activeWarsOf(database, A.houseId);
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [D.slime.id, cells[0].q, cells[0].r]);
    await expect(activity.startSiege(A.slime.id)).rejects.toMatchObject({ code: 'defenders' });
    // На войне нападение на запрещённой земле — не преступление.
    await database.query('UPDATE territories SET pk_forbidden = true WHERE id = $1', [target]);
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [A.slime.id, cells[0].q, cells[0].r]);
    await pvp.attack(A.slime.id, D.slime.id);
    expect((await database.query('SELECT 1 FROM outlaws WHERE slime_id = $1', [A.slime.id])).rows).toHaveLength(0);
    const far = await farCell();
    await database.query("UPDATE slimes SET activity = NULL, q = $2, r = $3 WHERE id = $1", [D.slime.id, far.q, far.r]);
    await database.query("UPDATE slimes SET activity = NULL WHERE id = $1", [A.slime.id]);
    await database.query("UPDATE pvp_fights SET status = 'done'");

    await items.saveSkill(database, A.slime.id, 'siege', { practice: 1000, manual_successes: 5, mastered_at: clock.now() }, clock.now());
    // Хозяину усадьбы — о начале удара; защитник пришёл до удара — «осада сорвалась» (GDD §6.3.3, §8.1.2).
    const toD = async (key) => (await database.query("SELECT payload FROM outbox WHERE chat_id = $1 AND payload->>'key' = $2 ORDER BY id DESC LIMIT 1", [D.userId, key])).rows[0]?.payload;
    await database.query('DELETE FROM outbox');
    await activity.startSiege(A.slime.id);
    const alarm = await toD('war.siege_alarm');
    expect(alarm.params).toMatchObject({ name: A.slime.name, min: 30 });
    expect(translate('ru', alarm.key, { ...alarm.params, house: 'Х' })).toContain('осаждает твою усадьбу');
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [D.slime.id, cells[0].q, cells[0].r]);
    clock.advance(31 * MIN);
    while (await scheduler.runOnce()) { /* удар */ }
    expect(await toD('war.siege_blocked_defender')).toBeTruthy();
    expect(await toD('war.siege_hit_defender')).toBeUndefined();
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [D.slime.id, far.q, far.r]);
    for (let i = 0; i < 5; i++) {
      await activity.startSiege(A.slime.id);
      clock.advance(31 * MIN);
      while (await scheduler.runOnce()) { /* осада и тики войны */ }
      if ((await war.getWar(database, w.id)).status === 'ended') break;
    }
    const ended = await war.getWar(database, w.id);
    expect(ended.outcome).toBe('captured');
    // Удары до падения — хозяину «−N прочности, осталось M»; само падение — концом войны.
    const hits = (await database.query("SELECT payload FROM outbox WHERE chat_id = $1 AND payload->>'key' = 'war.siege_hit_defender'", [D.userId])).rows;
    expect(hits.length).toBeGreaterThan(0);
    for (const { payload } of hits) expect(payload.params.left).toBeGreaterThan(0);
    expect((await database.query("SELECT 1 FROM outbox WHERE chat_id = $1 AND payload->>'key' = 'war.end_captured'", [D.userId])).rows.length).toBeGreaterThan(0);
    const t = await land.getTerritory(database, target);
    expect(t.owner_house_id).toBe(A.houseId);
    expect(new Date(t.hold_until).getTime()).toBeGreaterThan(clock.now().getTime());
    // Не построил за 3 дня — ничья.
    clock.advance(3 * DAY + HOUR);
    await tx((db) => landService.checkLand(db, clock.now()));
    expect((await land.getTerritory(database, target)).owner_house_id).toBeNull();
  });

  test('исходы: армия выбита (24 ч без нападающих), истощение, мир', async () => {
    const atk = await newHouse(cells[1]);
    const def = await newHouse(cells[1]);
    await land.setOwner(database, target, def.houseId, clock.now());
    const other = (await database.query('SELECT q, r, territory_id FROM cells WHERE territory_id NOT IN ($1) AND terrain = $2 ORDER BY q DESC LIMIT 1', [target, 'meadow'])).rows[0];
    await land.setOwner(database, other.territory_id, atk.houseId, clock.now());
    await fundWar(atk.houseId, other, 10); // ровно на первый день
    await database.query("INSERT INTO casus_belli (house_id, against_house_id, reason) VALUES ($1, $2, 'banditry'), ($1, $2, 'banditry'), ($1, $2, 'banditry')", [atk.houseId, def.houseId]);
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [atk.slime.id, other.q, other.r]);

    let w = await tx((db) => war.declare(db, atk.houseId, { casus: 'banditry', defenderId: def.houseId, territoryId: target }, clock.now()));
    clock.advance(25 * HOUR);
    while (await scheduler.runOnce()) { /* тики */ }
    expect((await war.getWar(database, w.id)).outcome).toBe('knocked_out');

    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) SELECT 'coin_copper', 10, 'storage', id FROM buildings WHERE house_id = $1 AND kind = 'storage'", [atk.houseId]);
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [atk.slime.id, cells[1].q, cells[1].r]);
    w = await tx((db) => war.declare(db, atk.houseId, { casus: 'banditry', defenderId: def.houseId, territoryId: target }, clock.now()));
    clock.advance(DAY + HOUR);
    while (await scheduler.runOnce()) { /* тики */ }
    expect((await war.getWar(database, w.id)).outcome).toBe('exhausted');

    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) SELECT 'coin_copper', 10, 'storage', id FROM buildings WHERE house_id = $1 AND kind = 'storage'", [atk.houseId]);
    w = await tx((db) => war.declare(db, atk.houseId, { casus: 'banditry', defenderId: def.houseId, territoryId: target }, clock.now()));
    expect(await tx((db) => war.proposePeace(db, atk.houseId, w.id, clock.now()))).toBe(false);
    expect(await tx((db) => war.proposePeace(db, def.houseId, w.id, clock.now()))).toBe(true);
    expect((await war.getWar(database, w.id)).outcome).toBe('peace');
  });

  test('мятеж: вассал захватил усадьбу господина — независим', async () => {
    const liege = await newHouse(cells[0]);
    const rebel = await newHouse(cells[0]);
    await database.query('UPDATE houses SET liege_house_id = $2 WHERE id = $1', [rebel.houseId, liege.houseId]);
    await land.setOwner(database, target, liege.houseId, clock.now());
    await database.query("UPDATE buildings SET status = 'ruined' WHERE territory_id = $1", [target]);
    await built('manor', cells[0], liege.houseId);
    const other = (await database.query('SELECT q, r, territory_id FROM cells WHERE territory_id <> $1 AND terrain = $2 ORDER BY q LIMIT 1', [target, 'field'])).rows[0];
    await land.setOwner(database, other.territory_id, rebel.houseId, clock.now());
    await fundWar(rebel.houseId, other, 50);
    const far = await farCell();
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [liege.slime.id, far.q, far.r]);
    const w = await tx((db) => war.declare(db, rebel.houseId, { casus: 'rebellion', defenderId: liege.houseId, territoryId: target }, clock.now()));
    await database.query("UPDATE buildings SET durability = 1 WHERE territory_id = $1 AND kind = 'manor' AND status = 'active'", [target]);
    await activity.startSiege(rebel.slime.id);
    clock.advance(31 * MIN);
    await scheduler.runOnce();
    expect((await war.getWar(database, w.id)).outcome).toBe('captured');
    expect((await realm.getHouse(database, rebel.houseId)).liege_house_id).toBeNull();
  });

  test('сопровождение: охраняемый дошёл до цели в отряде с исполнителем', async () => {
    const giver = await newHouse(cells[0]);
    const guard = await newHouse(cells[0]);
    const b = await built('quest_board', cells[1], giver.houseId);
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [giver.slime.id, cells[1].q, cells[1].r]);
    await items.addToInventory(database, giver.slime.id, { typeKey: 'coin_copper', quantity: 10 });
    const g = await reload(giver.slime);
    const { quest } = await tx((db) => questService.post(db, g, {
      template: 'escort', params: { territory: target, n: 1 }, rewardCoin: 'coin_copper', rewardAmount: 5, days: 3, repeats: 1, now: clock.now()
    }));
    expect(quest.params).toMatchObject({ slimeId: giver.slime.id, territory: target });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [guard.slime.id, cells[1].q, cells[1].r]);
    const gs = await reload(guard.slime);
    await tx((db) => questService.take(db, gs, quest.id, clock.now()));
    await expect(tx((db) => questService.handIn(db, gs, quest.id, clock.now()))).rejects.toMatchObject({ code: 'not_complete' }); // не в отряде
    await tx((db) => party.invite(db, g, gs.id));
    const [inv] = await party.pendingForHouse(database, guard.houseId);
    await tx((db) => party.respond(db, guard.houseId, inv.id, true));
    expect(cells.some((c) => c.q === cells[1].q && c.territory_id === target)).toBe(true);
    await tx((db) => questService.handIn(db, gs, quest.id, clock.now()));
    expect((await items.countByType(database, gs.id)).coin_copper).toBe(5);
    expect(b.id).toBeTruthy();
  });

  test('АФК «Осада»: есть война на клетке — осаждать; нет — шаг выполнен', () => {
    const base = { behavior: { scenarios: [{ id: 's1', name: 'Осада', enabled: true, steps: [{ type: 'siege' }], refine: {} }] }, afkState: null, hpPct: 100,
      fatigue: 0, foodSlots: [], q: 0, r: 0, cell: { terrain: 'field' }, inventory: [], counts: {}, equipped: [], mastered: new Set(['siege']), targets: {}, now: new Date() };
    expect(behavior.decide({ ...base, here: { siege: { warId: 1 } } }).action).toEqual({ type: 'siege' });
    expect(behavior.decide({ ...base, here: {} }).action.type).toBe('wait');
  });

  test('экраны: ⚔️ Война и 👥 Отряд', async () => {
    const atk = await newHouse(cells[1]);
    const def = await newHouse(cells[1]);
    await database.query("INSERT INTO casus_belli (house_id, against_house_id, reason) VALUES ($1, $2, 'banditry')", [atk.houseId, def.houseId]);
    const other = (await database.query('SELECT territory_id FROM cells WHERE territory_id <> $1 LIMIT 1 OFFSET 40', [target])).rows[0];
    await land.setOwner(database, other.territory_id, def.houseId, clock.now());
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerWarHandlers(bot, { database, activity, ...screen });
    registerPartyHandlers(bot, { database, pvp, ...screen });
    const ctx = createCtx(atk.userId);
    await bot.sendCallback(ctx, 'wr:o');
    expect(ctx.out.edits[0].text).toContain('Войн нет');
    // Без земли страны нет — и войны тоже (GDD §3.8.4).
    await bot.sendCallback(ctx, 'wr:d');
    expect(ctx.out.answers.pop()).toMatchObject({ show_alert: true });
    await bot.sendCallback(ctx, `wr:dt:banditry:${def.houseId}:${other.territory_id}`);
    expect(ctx.out.answers.pop()).toMatchObject({ show_alert: true });
    expect(ctx.out.edits).toHaveLength(1);
    const mine = (await database.query('SELECT territory_id FROM cells WHERE territory_id NOT IN ($1, $2) LIMIT 1 OFFSET 80', [target, other.territory_id])).rows[0];
    await land.setOwner(database, mine.territory_id, atk.houseId, clock.now());
    await bot.sendCallback(ctx, 'wr:d');
    expect(buttons(ctx.out.edits[1].extra)).toContain(`wr:dc:banditry:${def.houseId}`);
    await bot.sendCallback(ctx, `wr:dc:banditry:${def.houseId}`);
    expect(buttons(ctx.out.edits[2].extra)).toContain(`wr:dt:banditry:${def.houseId}:${other.territory_id}`);
    await bot.sendCallback(ctx, `wr:dt:banditry:${def.houseId}:${other.territory_id}`);
    expect(ctx.out.answers.pop()).toMatchObject({ show_alert: true }); // нет денег на первый день

    await bot.sendCallback(ctx, 'pt:o');
    expect(ctx.out.edits[ctx.out.edits.length - 1].text).toContain('Отряд');
    await bot.sendCallback(ctx, 'pt:i');
    await bot.sendText(ctx, def.slime.name);
    expect(ctx.out.replies.map((r) => r.text).join('\n')).toContain('Приглашение отправлено');
  });
});
