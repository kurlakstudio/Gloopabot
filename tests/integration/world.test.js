// Интеграция слоя 6a: запасы и истощение, рейд-боссы, сезоны и погода (техдизайн слоя 6).
// Нужна DATABASE_URL_TEST (все таблицы в ней очищаются!). Без неё — пропуск.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createCombatService } = require('../../src/services/combatService');
const { createScheduler } = require('../../src/worker/scheduler');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerLifeHandlers } = require('../../src/handlers/life-handlers');
const { registerAfkHandlers } = require('../../src/handlers/afk-handlers');
const { createAfkService } = require('../../src/services/afkService');
const { ensurePlayer } = require('../../src/services/playerService');
const worldService = require('../../src/services/worldService');
const reserves = require('../../src/repositories/reserves');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const HOUR = 60 * 60 * 1000;
const zeroRng = { next: () => 0 };
const WINTER = '2026-12-30T09:00:00Z';
const SPRING = '2026-12-08T09:00:00Z';

describeDb('слой 6a: мир дышит (PostgreSQL)', () => {
  let clock;
  let activity;
  let movement;
  let combat;
  let scheduler;
  let meadow;
  let territoryId;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, world_firsts, payments, inspiration_activations,
      raid_damage, raid_bosses, territory_reserves, slimes, houses, scheduled_events, cells, territories, districts, regions, biomes
      RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    meadow = (await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE c.terrain = 'meadow' AND t.is_starter_zone ORDER BY abs(c.q) + abs(c.r) LIMIT 1`)).rows[0];
    territoryId = meadow.territory_id;
  });

  afterAll(async () => {
    await database.close();
  });

  beforeEach(async () => {
    clock = createFakeClock(NEUTRAL_TIME);
    activity = createActivityService({ database, clock, rngFor: () => zeroRng });
    movement = createMovementService({ database, clock });
    combat = createCombatService({ database, clock, rng: zeroRng });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, [combat.TURN_EVENT]: combat.handleTurnEvent }
    });
    await database.query('DELETE FROM outbox');
  });

  let nextUser = 6000;
  async function slimeAt(cell) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cell.q, cell.r]);
    return players.getSlime(database, slime.id);
  }

  async function gatherOnce(slimeId, resource) {
    await activity.startGather(slimeId, resource);
    clock.advance(HOUR);
    await scheduler.runOnce();
  }

  const outboxKeys = async () => (await database.query("SELECT payload->>'key' AS k FROM outbox ORDER BY id")).rows.map((r) => r.k);

  test('добыча убавляет запас; истощение — рейд-босс, дальше добывать нельзя', async () => {
    const slime = await slimeAt(meadow);
    await gatherOnce(slime.id, 'berries');
    const [row] = await reserves.listReserves(database, territoryId);
    expect(row.resource).toBe('berries');
    expect(row.amount).toBeLessThan(row.max);

    await reserves.setReserve(database, territoryId, 'berries', 1);
    await gatherOnce(slime.id, 'berries');
    const inv = (await items.listInventory(database, slime.id)).filter((i) => i.type_key === 'berries');
    expect(inv.reduce((s, i) => s + Number(i.quantity), 0)).toBeGreaterThanOrEqual(2);
    expect((await reserves.listReserves(database, territoryId))[0].amount).toBe(0);
    const [boss] = await reserves.listAliveBosses(database, territoryId);
    expect(boss).toMatchObject({ resource: 'berries', boss_key: 'jam_giant_young', hp: 100, max_hp: 100 });
    expect(await outboxKeys()).toContain('gather.depleted');
    // Для сводки рода — запись в журнале: истощил и разбудил рейд-босса.
    const { rows: dep } = await database.query("SELECT params FROM journal_entries WHERE slime_id = $1 AND type = 'world.depleted'", [slime.id]);
    expect(dep).toHaveLength(1);
    expect(dep[0].params).toMatchObject({ resource: 'berries' });
    await expect(activity.startGather(slime.id, 'berries')).rejects.toMatchObject({ code: 'depleted' });
  });

  test('рейд вдвоём: общий запас здоровья, урон по участникам, награда и восстановление запаса', async () => {
    const [boss] = await reserves.listAliveBosses(database, territoryId);
    await database.query('UPDATE raid_bosses SET hp = 30 WHERE id = $1', [boss.id]);
    const a = await slimeAt(meadow);
    const b = await slimeAt(meadow);
    await combat.startRaid(a.id, boss.id);
    await combat.startRaid(b.id, boss.id);

    let resA = await combat.act(a.id, 'melee');
    expect(resA.outcome).toBe('continue');
    expect((await reserves.getBoss(database, boss.id)).hp).toBeLessThan(30);
    let resB;
    for (let i = 0; i < 20; i++) {
      resB = await combat.act(b.id, 'melee');
      if (resB.outcome !== 'continue') break;
    }
    expect(resB.outcome).toBe('win');
    expect(resB.loot[0]).toMatchObject({ typeKey: 'berries' });

    const after = await reserves.listReserves(database, territoryId);
    expect(after[0].amount).toBe(after[0].max);
    expect((await reserves.getBoss(database, boss.id)).defeated_at).not.toBeNull();
    const dmg = await reserves.listDamage(database, boss.id);
    expect(dmg.map((d) => d.slime_id).sort()).toEqual([a.id, b.id].sort());
    expect(await outboxKeys()).toEqual(expect.arrayContaining(['raid.victory']));

    // Первый участник опоздал к последнему удару: награда уже выдана, бой кончается.
    resA = await combat.act(a.id, 'melee');
    expect(resA.outcome).toBe('raid_over');
    expect((await items.listInventory(database, a.id)).some((i) => i.type_key === 'berries')).toBe(true);
    await expect(activity.startGather(a.id, 'berries')).resolves.toBeTruthy();
  });

  test('рейд: не влезло в сумку — без склада рода слайму сверх сумки (перегруз, шаг вдвое дольше); со складом — на склад', async () => {
    const { OVERLOAD } = require('../../src/constants/recipes');
    const houseService = require('../../src/services/houseService');
    const c = await slimeAt(meadow);
    await items.addToInventory(database, c.id, { typeKey: 'stone', quantity: 10 }); // 30 кг — сумка полна
    const boss = await reserves.spawnBoss(database, { territoryId, resource: 'berries', bossKey: 'thorn_giant', hp: 10, at: clock.now() });
    await database.query('INSERT INTO raid_damage (boss_id, slime_id, damage) VALUES ($1, $2, 10)', [boss.id, c.id]);
    await database.query('DELETE FROM outbox');
    const got = await database.transaction((db) => worldService.defeatBoss(db, boss, clock.now()));
    const berries = (await items.countByType(database, c.id)).berries || 0;
    expect(berries).toBeGreaterThan(0);
    expect(got.get(c.id)).toBe(berries);
    expect((await items.overloadOf(database, c.id)).over).toBe(true);
    const { rows: [msg] } = await database.query('SELECT payload FROM outbox ORDER BY id LIMIT 1');
    expect(msg.payload.key).toBe('raid.victory_overload');
    // Перегруз — шаг вдвое дольше.
    const target = (await database.query(`SELECT c.q, c.r FROM cells c WHERE c.terrain = 'meadow' AND NOT (c.q = $1 AND c.r = $2)
      ORDER BY abs(c.q - $1) + abs(c.r - $2) LIMIT 1`, [meadow.q, meadow.r])).rows[0];
    const movement = require('../../src/services/movementService').createMovementService({ database, clock });
    const heavy = await movement.startMove(c.id, target);
    await movement.stop(c.id);
    await database.query("DELETE FROM items WHERE container_type = 'slime' AND container_id = $1", [c.id]);
    const light = await movement.startMove(c.id, target);
    await movement.stop(c.id);
    expect(heavy.firstStepAt - clock.now()).toBeCloseTo((light.firstStepAt - clock.now()) * OVERLOAD.stepMultiplier, -2);

    // Со складом рода — остаток на склад, перегруза нет.
    const owner = await players.getSlimeOwner(database, c.id);
    const land = require('../../src/repositories/land');
    const st = await land.createBuilding(database, { territoryId, q: meadow.q, r: meadow.r, kind: 'storage', houseId: owner.house_id });
    await land.setStatus(database, st.id, 'active', { completedAt: clock.now(), durability: 300 });
    await items.addToInventory(database, c.id, { typeKey: 'stone', quantity: 10 });
    const boss2 = await reserves.spawnBoss(database, { territoryId, resource: 'berries', bossKey: 'thorn_giant', hp: 10, at: clock.now() });
    await database.query('INSERT INTO raid_damage (boss_id, slime_id, damage) VALUES ($1, $2, 10)', [boss2.id, c.id]);
    await database.query('DELETE FROM outbox');
    await database.transaction((db) => worldService.defeatBoss(db, boss2, clock.now()));
    expect((await items.overloadOf(database, c.id)).over).toBe(false);
    expect((await houseService.listStorage(database, st.id)).some((i) => i.type_key === 'berries')).toBe(true);
    const { rows: [msg2] } = await database.query('SELECT payload FROM outbox ORDER BY id LIMIT 1');
    expect(msg2.payload.key).toBe('raid.victory_stored');
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id = $1", [st.id]);
  });

  test('зимой трав нет; весной поймы непроходимы, осенью — проходимы', async () => {
    const slime = await slimeAt(meadow);
    clock.set(WINTER);
    await expect(activity.startGather(slime.id, 'herbs')).rejects.toMatchObject({ code: 'out_of_season' });

    const flood = (await database.query(`SELECT c.q, c.r FROM cells c WHERE c.terrain = 'floodplain'
      ORDER BY abs(c.q - $1) + abs(c.r - $2) LIMIT 1`, [meadow.q, meadow.r])).rows[0];
    // Весной в пойму пройти можно, но дольше: постройки там не отрезаны на весь сезон.
    clock.set(SPRING);
    const wet = await movement.startMove(slime.id, flood);
    expect(wet).toBeTruthy();
    const springMinutes = (await players.getSlime(database, slime.id)).activity.totalMinutes;
    await movement.stop(slime.id);
    clock.set(NEUTRAL_TIME);
    await expect(movement.startMove(slime.id, flood)).resolves.toBeTruthy();
    const dryMinutes = (await players.getSlime(database, slime.id)).activity.totalMinutes;
    expect(springMinutes).toBeGreaterThan(dryMinutes);
  });

  test('смена сезона: одно событие, объявление в ленте и следующее', async () => {
    process.env.WORLD_FEED_CHAT_ID = '-100999';
    const prevEnv = process.env.BOT_ENV;
    delete process.env.BOT_ENV;
    try {
      clock.set(SPRING);
      expect(await database.transaction((db) => worldService.scheduleNextSeason(db, clock.now()))).toBe(true);
      expect(await database.transaction((db) => worldService.scheduleNextSeason(db, clock.now()))).toBe(false);
      const { rows: [ev] } = await database.query("SELECT * FROM scheduled_events WHERE type = 'world.season' AND status = 'pending'");
      expect(ev.due_at.toISOString()).toBe('2026-12-13T21:00:00.000Z'); // пн 00:00 МСК — лето
      clock.set(ev.due_at);
      await database.transaction((db) => worldService.handleSeasonEvent(db, ev, clock.now()));
      const feed = (await database.query("SELECT payload FROM outbox WHERE kind = 'feed'")).rows;
      expect(feed[0].payload.keys.season).toBe('season.summer');
      const next = await database.query("SELECT due_at FROM scheduled_events WHERE type = 'world.season' AND status = 'pending' ORDER BY due_at DESC LIMIT 1");
      expect(next.rows[0].due_at.toISOString()).toBe('2026-12-20T21:00:00.000Z');
    } finally {
      delete process.env.WORLD_FEED_CHAT_ID;
      if (prevEnv !== undefined) process.env.BOT_ENV = prevEnv;
    }
  });

  test('экраны: сезон и запасы в 🗺, кнопка рейда, прогноз', async () => {
    const slime = await slimeAt(meadow);
    await reserves.setReserve(database, territoryId, 'berries', 0);
    const boss = await database.transaction((db) => reserves.spawnBoss(db, {
      territoryId, resource: 'berries', bossKey: 'thorn_giant_young', hp: 100, at: clock.now()
    }));
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLifeHandlers(bot, { database, activity, combat, ...screen });
    const ctx = createCtx(nextUser);
    await database.query('UPDATE users SET selected_slime_id = $2 WHERE user_id = $1', [nextUser, slime.id]);

    await bot.sendCallback(ctx, 'm:map');
    const map = ctx.out.edits[0];
    expect(map.text).toMatch(/Осень|Весна|Лето|Зима/);
    expect(map.text).toContain('Запасы территории');
    expect(map.text).toContain('Ягоды — истощено');
    expect(map.text).toContain('Молодой чертополох');
    expect(buttons(map.extra)).toContain('w:fc');
    expect(buttons(map.extra)).not.toContain(`r:${boss.id}`); // бой с боссом — в «Делах», не на карте
    await bot.sendCallback(ctx, 'm:work');
    const work = ctx.out.edits.at(-1);
    expect(work.text).toContain('Молодой чертополох');
    expect(buttons(work.extra)).toContain(`r:${boss.id}`);
    ctx.out.edits.splice(1);

    await bot.sendCallback(ctx, 'w:fc');
    expect(ctx.out.edits[1].text).toContain('Прогноз');
    expect(ctx.out.edits[1].text).toContain('Следующий сезон');

    await bot.sendCallback(ctx, `r:${boss.id}`);
    expect(ctx.out.replies[0].text).toContain('Молодой чертополох');
    expect((await players.getSlime(database, slime.id)).activity.raid_boss_id).toBe(Number(boss.id));
  });

  test('редактор: сезоны сценария в 🧠', async () => {
    const slime = await slimeAt(meadow);
    const afk = createAfkService({ database, clock, movement, activity, combat });
    const id = await afk.addPreset(slime.id, 'forage_eat', 'Сбор');
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerAfkHandlers(bot, { database, afk, ...screen });
    const ctx = createCtx(nextUser);

    await bot.sendCallback(ctx, `k:s:${id}`);
    expect(ctx.out.edits[0].text).toContain('Сезоны: все');
    await bot.sendCallback(ctx, `k:sea:${id}`);
    expect(buttons(ctx.out.edits[1].extra)).toEqual(expect.arrayContaining([`k:sz:${id}:winter`]));
    await bot.sendCallback(ctx, `k:sz:${id}:winter`);
    const sc = (await players.getSlime(database, slime.id)).behavior.scenarios.find((x) => x.id === id);
    expect(sc.refine.start_if).toEqual([{ field: 'season', seasons: ['spring', 'summer', 'autumn'] }]);
    await bot.sendCallback(ctx, `k:sz:${id}:winter`);
    const back = (await players.getSlime(database, slime.id)).behavior.scenarios.find((x) => x.id === id);
    expect(back.refine.start_if).toEqual([]); // снова все сезоны — условия нет
  });

  // Последний в файле: стирает всё.
  test('world:reset — стирает игроков и мир (кроме учёта миграций) и пишет новый портретный мир', async () => {
    const { resetWorld } = require('../../scripts/reset-world');
    await ensurePlayer(database, { userId: 59001, firstName: 'R', language: 'ru' });
    expect(Number((await database.query('SELECT count(*) FROM slimes')).rows[0].count)).toBeGreaterThan(0);
    const gen = generateMezhdurechye();
    const res = await database.transaction((db) => resetWorld(db, gen));
    expect(res.territories).toBe(150);
    for (const t of ['users', 'slimes', 'houses', 'items', 'journal_entries', 'scheduled_events', 'outbox']) {
      expect(Number((await database.query(`SELECT count(*) FROM ${t}`)).rows[0].count)).toBe(0);
    }
    expect(Number((await database.query('SELECT count(*) FROM cells')).rows[0].count)).toBe(gen.cells.length);
    expect(Number((await database.query('SELECT count(*) FROM schema_migrations')).rows[0].count)).toBeGreaterThan(30);
    const { rows: regions } = await database.query('SELECT key FROM regions ORDER BY id');
    expect(regions.map((r) => r.key)).toEqual(['foothills', 'forest_bank', 'mid', 'steppe_bank', 'delta']);
    world.resetTerrainCache();
  });
  test('последнее не делят (GDD §3.6.1): осталось не больше, чем добывает род, — АФК не начинает, вручную и чужой род — можно', async () => {
    const cell = (await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE c.terrain = 'meadow' AND t.is_starter_zone AND c.territory_id <> $1 ORDER BY abs(c.q) + abs(c.r) LIMIT 1`, [territoryId])).rows[0];
    const a = await slimeAt(cell);
    const b = await players.createSlime(database, { houseId: a.house_id, name: 'Второй', q: cell.q, r: cell.r });
    const stranger = await slimeAt(cell);
    await reserves.lockReserve(database, cell.territory_id, 'berries');
    await reserves.setReserve(database, cell.territory_id, 'berries', 1);
    await activity.startGather(a.id, 'berries'); // первый рода — вручную, берёт последнее
    const info = await world.getCellInfo(database, cell.q, cell.r);
    const bRow = await players.getSlime(database, b.id);
    expect(await worldService.gatherBlocker(database, info, 'berries', clock.now(), { slime: bRow })).toBe('claimed');
    expect(await worldService.gatherBlocker(database, info, 'berries', clock.now(), { slime: await players.getSlime(database, a.id) })).toBeNull(); // себя не считает
    expect(await worldService.gatherBlocker(database, info, 'berries', clock.now())).toBeNull(); // без слайма — по-старому
    await database.query('UPDATE slimes SET afk = true WHERE id IN ($1, $2)', [b.id, stranger.id]);
    await expect(activity.startGather(b.id, 'berries')).rejects.toMatchObject({ code: 'claimed' });
    await activity.startGather(stranger.id, 'berries'); // чужой род не в счёт
    // Двоих хватает на двоих: запас 2, добывает один — второму можно.
    await reserves.setReserve(database, cell.territory_id, 'berries', 2);
    await database.query("UPDATE slimes SET activity = NULL WHERE id = $1", [stranger.id]);
    expect(await worldService.gatherBlocker(database, info, 'berries', clock.now(), { slime: bRow })).toBeNull();
    // Вручную (не АФК) — можно и последнее.
    await reserves.setReserve(database, cell.territory_id, 'berries', 1);
    await database.query('UPDATE slimes SET afk = false WHERE id = $1', [b.id]);
    await activity.startGather(b.id, 'berries');
    expect((await players.getSlime(database, b.id)).activity).toMatchObject({ type: 'gather', resource: 'berries' });
  });
  test('/admin_last_share: второй слайм рода добывает на клетке выбранного, запас 1 — АФК выбранного не берётся; повтор — «уже»; синтаксис; не админу — тишина', async () => {
    const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
    const field = (await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE c.terrain = 'field' AND t.is_starter_zone ORDER BY abs(c.q) + abs(c.r) LIMIT 1`)).rows[0];
    const me = await slimeAt(field);
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = String(nextUser);
    const abot = createFakeBot();
    registerAdminHandlers(abot, { database, activity });
    const admin = createCtx(nextUser);
    const send = async (arg) => { admin.match = arg; await abot.sendCommand(admin, 'admin_last_share'); return admin.out.replies.at(-1)?.text; };
    try {
      expect(await send('x')).toContain('Синтаксис: /admin_last_share');
      expect(await send('wild_grain')).toContain('/admin_slimes 2');
      const mate = await players.createSlime(database, { houseId: me.house_id, name: 'Напарник', q: 0, r: 0 });
      expect(await send('wild_grain')).toMatch(/^🤝 «Напарник» на клетке \(.+\) добывает «🌾 Дикие злаки» \(≈\d+ мин\), запас на территории — 1/);
      expect(await players.getSlime(database, mate.id)).toMatchObject({ q: field.q, r: field.r, activity: { type: 'gather', resource: 'wild_grain' } });
      expect((await reserves.listReserves(database, field.territory_id)).find((x) => x.resource === 'wild_grain').amount).toBe(1);
      expect(await send('wild_grain')).toMatch(/^🤝 Уже:/);
      await database.query('UPDATE slimes SET afk = true WHERE id = $1', [me.id]);
      await expect(activity.startGather(me.id, 'wild_grain')).rejects.toMatchObject({ code: 'claimed' });
      const stranger = createCtx(nextUser + 1000);
      stranger.match = 'wild_grain';
      await abot.sendCommand(stranger, 'admin_last_share');
      expect(stranger.out.replies).toHaveLength(0);
    } finally {
      process.env.ADMIN_IDS = prevAdmins ?? '';
    }
  });
});
