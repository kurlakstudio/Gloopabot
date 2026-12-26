// Интеграция слоя 8c: ПК, «преступник», «Награда за голову», разбой (техдизайн слоя 8, §4).
// Нужна DATABASE_URL_TEST.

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
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerPvpHandlers } = require('../../src/handlers/pvp-handlers');
const { registerBuildingHandlers } = require('../../src/handlers/building-handlers');
const { registerLandHandlers } = require('../../src/handlers/land-handlers');
const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
const { registerHoldingsHandlers } = require('../../src/handlers/holdings-handlers');
const events = require('../../src/repositories/events');
const { ensurePlayer } = require('../../src/services/playerService');
const questService = require('../../src/services/questService');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { BUILDINGS } = require('../../src/constants/buildings');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const MIN = 60 * 1000;
const zeroRng = { next: () => 0 };

describeDb('слой 8c: ПК и разбой (PostgreSQL)', () => {
  let clock;
  let activity;
  let pvp;
  let scheduler;
  let cell;
  let starter;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.INSPIRATION_MODE = 'test';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, slime_perks, quest_mastery, quests, pvp_fights, outlaws, casus_belli,
      outbox, journal_entries, world_firsts, payments, inspiration_activations, trades, market_accounts, market_lots, shelters,
      site_contributions, buildings, raid_damage, raid_bosses, territory_reserves, slimes, houses, scheduled_events, cells,
      territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    cell = (await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND c.terrain = 'meadow' ORDER BY c.q, c.r LIMIT 1`)).rows[0];
    starter = (await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE t.is_starter_zone AND c.terrain = 'meadow' LIMIT 1`)).rows[0];
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  beforeEach(async () => {
    clock = createFakeClock(NEUTRAL_TIME);
    activity = createActivityService({ database, clock, rngFor: () => zeroRng });
    const combat = createCombatService({ database, clock, rng: zeroRng });
    pvp = createPvpService({ database, clock, activity, combat, rng: zeroRng });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, [pvp.TURN_EVENT]: pvp.handleTurnEvent,
        'slime.think': async () => 'done', [combat.REVIVE_EVENT]: combat.handleReviveEvent }
    });
    await database.query('DELETE FROM outbox');
  });

  let nextUser = 9900;
  async function slimeAt(c, { afk = false } = {}) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3, afk = $4 WHERE id = $1', [slime.id, c.q, c.r, afk]);
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  const give = (s, typeKey, quantity) => items.addToInventory(database, s.id, { typeKey, quantity });
  // Сколько у слайма: вещи в сумке, монеты — в казне его рода (GDD §4.4.1).
  const count = async (s, typeKey) => (await items.spendable(database, s.id))[typeKey] || 0;
  const strong = (s) => items.saveSkill(database, s.id, 'melee', { practice: 300, manual_successes: 0, mastered_at: null }, clock.now());
  const fightOf = async (s) => (await database.query('SELECT * FROM pvp_fights WHERE (a_slime_id = $1 OR b_slime_id = $1) ORDER BY id DESC LIMIT 1', [s.id])).rows[0];
  async function fightToEnd(attacker) {
    for (let i = 0; i < 40; i++) {
      const f = await fightOf(attacker);
      if (f.status === 'done') return f;
      await pvp.choose(attacker.id, 'melee');
    }
    return fightOf(attacker);
  }

  test('мир внутри страны: на её земле роды одной страны не нападают и не грабят; чужая земля, чужая страна и война — можно', async () => {
    const { realmView } = require('../../src/views/realmView');
    const [a, b, foe] = [await slimeAt(cell), await slimeAt(cell), await slimeAt(cell)];
    const own = (houseId) => database.query('UPDATE territories SET owner_house_id = $2 WHERE id = $1', [cell.territory_id, houseId]);
    await database.query('UPDATE houses SET liege_house_id = $2 WHERE id = $1', [b.house_id, a.house_id]);
    await own(a.house_id);
    const store = await land.createBuilding(database, { territoryId: cell.territory_id, q: cell.q, r: cell.r, kind: 'storage', houseId: a.house_id });
    await land.setStatus(database, store.id, 'active', { durability: 100 });
    try {
      for (const [x, y] of [[a, b], [b, a]]) await expect(pvp.attack(x.id, y.id)).rejects.toMatchObject({ code: 'own_country' });
      await expect(activity.startBanditry(b.id, store.id)).rejects.toMatchObject({ code: 'own_country' });
      // Сайт: сосед по стране виден, но кнопок нет; чужак — цель.
      await database.query(`UPDATE users SET tutorial = '{"steps":{},"skipped":"2026-01-01"}' WHERE user_id = $1`, [b.userId]);
      const m = await realmView(database, { user: await players.getUser(database, b.userId), house: { id: b.house_id } }, b.id);
      expect(m.pvp.targets.find((t) => t.id === a.id).peace).toBe(true);
      expect(m.actions.filter((x) => x.name === 'pvp_attack').map((x) => x.targetId)).not.toContain(a.id);
      expect(m.actions.filter((x) => x.name === 'pvp_attack').map((x) => x.targetId)).toContain(foe.id);
      expect(m.actions.filter((x) => x.name === 'banditry')).toEqual([]);
      // Бот: в списке целей соседа нет, есть пояснение.
      const bot = createFakeBot();
      registerPvpHandlers(bot, { database, currentSlime: async () => players.getSlime(database, b.id), pvp, activity, showSection: async () => {} });
      const ctx = createCtx(b.userId);
      await bot.sendCallback(ctx, 'p:list');
      expect(buttons(ctx.out.edits.at(-1).extra)).not.toContain(`p:a:${a.id}`);
      expect(buttons(ctx.out.edits.at(-1).extra)).toContain(`p:a:${foe.id}`);
      expect(ctx.out.edits.at(-1).text).toContain('роды твоей страны');

      // Война между ними (мятеж) снимает мир.
      const { rows: [war] } = await database.query(
        `INSERT INTO wars (casus, attacker_house_id, defender_house_id, target_territory_id, last_presence_at, started_at) VALUES ('rebellion', $1, $2, $3, now(), now()) RETURNING id`,
        [b.house_id, a.house_id, cell.territory_id]);
      await database.query("INSERT INTO war_participants (war_id, house_id, side, role) VALUES ($1, $2, 'attacker', 'main'), ($1, $3, 'defender', 'main')", [war.id, b.house_id, a.house_id]);
      const { peaceAt } = require('../../src/services/realmPeace');
      expect(await (await peaceAt(database, b))(a.house_id)).toBe(false);
      await database.query('DELETE FROM war_participants WHERE war_id = $1', [war.id]);
      await database.query('DELETE FROM wars WHERE id = $1', [war.id]);
      expect(await (await peaceAt(database, b))(a.house_id)).toBe(true);

      // Чужая и ничья земля — нападать можно.
      await own(foe.house_id);
      expect(await (await peaceAt(database, b))(a.house_id)).toBe(false);
      await own(null);
      expect((await pvp.attack(b.id, a.id)).view).toBeTruthy();
      // Бой не доводим: снимаем его, чтобы не мешал следующим проверкам.
      await database.query("UPDATE pvp_fights SET status = 'done' WHERE b_slime_id = $1", [a.id]);
      await database.query('UPDATE slimes SET activity = NULL WHERE id = ANY($1::int[])', [[a.id, b.id]]);
      await database.query("UPDATE scheduled_events SET status = 'cancelled' WHERE type = $1 AND status = 'pending'", [pvp.TURN_EVENT]);
    } finally {
      await own(null);
      await land.setStatus(database, store.id, 'ruined').catch(() => {});
      await database.query('DELETE FROM buildings WHERE id = $1', [store.id]);
      await database.query('UPDATE houses SET liege_house_id = NULL WHERE id = $1', [b.house_id]);
      await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = ANY($1::int[])', [[a.id, b.id, foe.id], starter.q, starter.r]);
    }
  });

  test('нападение: не в стартовой зоне, на своей клетке; прерывает занятие жертвы', async () => {
    const a = await slimeAt(starter);
    const b = await slimeAt(starter);
    await expect(pvp.attack(a.id, b.id)).rejects.toMatchObject({ code: 'starter_zone' });

    const x = await slimeAt(cell);
    const y = await slimeAt({ q: cell.q + 1, r: cell.r });
    await expect(pvp.attack(x.id, y.id)).rejects.toMatchObject({ code: 'not_here' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [y.id, cell.q, cell.r]);
    await activity.startGather(y.id, 'berries');
    await pvp.attack(x.id, y.id);
    expect((await players.getSlime(database, y.id)).activity).toMatchObject({ type: 'pvp', opponent: x.name });
    const keys = (await database.query("SELECT payload->>'key' AS k FROM outbox")).rows.map((r) => r.k);
    expect(keys).toContain('pvp.attacked');
  });

  test('руками против АФК: победитель забирает 30 % ресурсов, казну не трогает (GDD §4.4.1), проигравший гибнет', async () => {
    const a = await slimeAt(cell);
    const b = await slimeAt(cell, { afk: true });
    await strong(a);
    await give(b, 'wood', 10);
    await give(b, 'coin_copper', 20);
    await pvp.attack(a.id, b.id);
    const f = await fightToEnd(a);
    expect(f.outcome).toBe('a_won');
    expect(await count(a, 'coin_copper')).toBe(0);
    expect(await count(b, 'coin_copper')).toBe(20); // монеты — в казне рода, ПК их не берёт
    expect(await count(a, 'wood')).toBe(3);
    const loser = await players.getSlime(database, b.id);
    expect(loser.state).toBe('dead');
    const kill = (await database.query("SELECT params FROM journal_entries WHERE slime_id = $1 AND type = 'pvp.kill'", [a.id])).rows[0];
    expect(kill.params.victimId).toBe(b.id);
    // Итог боя называет забранное — обеим сторонам.
    const ends = (await database.query("SELECT payload FROM outbox WHERE payload->>'key' IN ('pvp.end_won', 'pvp.end_lost') ORDER BY payload->>'key' DESC")).rows;
    expect(ends.map((r) => [r.payload.key, r.payload.pvp.loot])).toEqual([
      ['pvp.end_won', [{ item: 'wood', quantity: 3 }]], ['pvp.end_lost', [{ item: 'wood', quantity: 3 }]]
    ]);
    expect((await players.getSlime(database, a.id)).activity).toBeNull();
    expect((await items.getSkill(database, a.id, 'tactics')).practice).toBeGreaterThan(0);
  });

  test('руками против рук: раунд ждёт обоих; не выбрал за 30 секунд — блок', async () => {
    const a = await slimeAt(cell);
    const b = await slimeAt(cell);
    await pvp.attack(a.id, b.id);
    expect(await pvp.choose(a.id, 'melee')).toMatchObject({ waiting: true });
    await expect(pvp.choose(a.id, 'ranged')).rejects.toMatchObject({ code: 'chosen' });
    const res = await pvp.choose(b.id, 'ranged');
    expect(res.view.last).toMatchObject({ aAction: 'melee', bAction: 'ranged' });
    clock.advance(31 * 1000);
    await scheduler.runOnce();
    const f = await fightOf(a);
    expect(f.round).toBe(3);
    expect(f.last).toMatchObject({ aAction: 'block', bAction: 'block' });
  });

  test('ход выбран — кнопки хода прячутся: «ждём соперника», остаток секунд и «🔄 Обновить» (замечание владельца 2026-12-12)', async () => {
    // Своя клетка: на общей список «На кого напасть» ограничен 20 слаймами.
    const own = (await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND c.terrain = 'meadow' ORDER BY c.q DESC, c.r DESC LIMIT 1`)).rows[0];
    const a = await slimeAt(own);
    const b = await slimeAt(own);
    await pvp.attack(a.id, b.id);
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    registerPvpHandlers(bot, { database, activity, pvp, ...screen });
    const ctx = createCtx(a.userId);
    clock.advance(5 * 1000);
    await bot.sendCallback(ctx, 'p:melee');
    expect(ctx.out.answers.at(-1)).toBe('Ход выбран — ждём соперника');
    let last = ctx.out.edits.at(-1);
    expect(last.text).toContain('Твой ход: 💥 Натиск — ждём соперника.');
    expect(last.text).toContain('До конца раунда: 25 сек');
    expect(buttons(last.extra)).toEqual(['p:r']);

    clock.advance(10 * 1000);
    await bot.sendCallback(ctx, 'p:r');
    last = ctx.out.edits.at(-1);
    expect(last.text).toContain('До конца раунда: 15 сек');
    expect(buttons(last.extra)).toEqual(['p:r']);

    // Соперник походил — «Обновить» показывает новый раунд с кнопками хода.
    await pvp.choose(b.id, 'block');
    await bot.sendCallback(ctx, 'p:r');
    last = ctx.out.edits.at(-1);
    expect(last.text).toContain('Раунд 2. Выбери ход');
    expect(buttons(last.extra)).toEqual(['p:melee', 'p:ranged', 'p:block', 'p:flee']);

    // Регрессия: если соперник уже выбрал, ход разыгрывает раунд сразу — экран нового раунда с кнопками.
    await pvp.choose(b.id, 'block');
    await bot.sendCallback(ctx, 'p:ranged');
    last = ctx.out.edits.at(-1);
    expect(last.text).toContain('Раунд 3. Выбери ход');
    expect(buttons(last.extra)).toContain('p:melee');
  });

  test('запрет ПК: нападение — метка «преступник» на 3 дня; на преступника — без последствий', async () => {
    await database.query('UPDATE territories SET pk_forbidden = true WHERE id = $1', [cell.territory_id]);
    const a = await slimeAt(cell);
    const b = await slimeAt(cell, { afk: true });
    await pvp.attack(a.id, b.id);
    const { rows: [mark] } = await database.query('SELECT until FROM outlaws WHERE slime_id = $1', [a.id]);
    expect(new Date(mark.until).getTime()).toBe(clock.now().getTime() + 3 * 24 * 60 * MIN);
    expect((await fightOf(a)).crime).toBe(true);
    await fightToEnd(a);

    const c = await slimeAt(cell);
    await database.query('UPDATE slimes SET activity = NULL, state = $2 WHERE id = $1', [a.id, 'alive']);
    await pvp.attack(c.id, a.id);
    expect((await fightOf(c)).crime).toBe(false);
    expect((await database.query('SELECT 1 FROM outlaws WHERE slime_id = $1', [c.id])).rows).toHaveLength(0);
    await database.query('UPDATE territories SET pk_forbidden = false WHERE id = $1', [cell.territory_id]);
  });

  test('реакция «бежать»: АФК-жертва убегает', async () => {
    const a = await slimeAt(cell);
    const b = await slimeAt(cell, { afk: true });
    const s = await players.getSlime(database, b.id);
    await players.setBehavior(database, b.id, { ...(s.behavior || {}), scenarios: [], reactions: { attacked: { action: 'flee' } } });
    await pvp.attack(a.id, b.id);
    await pvp.choose(a.id, 'melee');
    expect((await fightOf(a)).outcome).toBe('fled');
    // Навык «Бегство» (GDD §3.12.3): попытка в ПК растит практику беглеца; у нападавшего — нет.
    expect(Number((await items.getSkill(database, b.id, 'flee')).practice)).toBeGreaterThan(0);
    expect(Number((await items.getSkill(database, a.id, 'flee')).practice)).toBe(0);

    // Защита после бегства (GDD §6.3.1): сбежавший минуту не атакуем и не нападает сам.
    expect(new Date((await players.getSlime(database, b.id)).fled_until).getTime()).toBe(clock.now().getTime() + MIN);
    expect((await players.getSlime(database, a.id)).fled_until).toBeNull();
    await expect(pvp.attack(a.id, b.id)).rejects.toMatchObject({ code: 'fled_target', params: { seconds: 60, name: b.name } });
    const c = await slimeAt(cell);
    await expect(pvp.attack(b.id, c.id)).rejects.toMatchObject({ code: 'fled_self', params: { seconds: 60 } });
    clock.advance(59.5 * 1000);
    await expect(pvp.attack(c.id, b.id)).rejects.toMatchObject({ code: 'fled_target', params: { seconds: 1 } });
    clock.advance(1000);
    await pvp.attack(c.id, b.id);
    expect((await players.getSlime(database, b.id)).activity).toMatchObject({ type: 'pvp', opponent: c.name });
  });

  test('регрессия: победа в ПК защиты после бегства не даёт никому', async () => {
    const a = await slimeAt(cell);
    const b = await slimeAt(cell, { afk: true });
    await strong(a);
    await pvp.attack(a.id, b.id);
    await fightToEnd(a);
    expect((await players.getSlime(database, a.id)).fled_until).toBeNull();
    expect((await players.getSlime(database, b.id)).fled_until).toBeNull();
  });

  test('«Награда за голову»: убил цель после взятия — сдать и получить награду', async () => {
    const owner = await slimeAt(cell);
    const b = await land.createBuilding(database, { territoryId: cell.territory_id, q: cell.q, r: cell.r, kind: 'quest_board', houseId: owner.house_id });
    await land.setStatus(database, b.id, 'active', { durability: BUILDINGS.quest_board.durability });
    const villain = await slimeAt(cell, { afk: true });
    await database.query('INSERT INTO outlaws (slime_id, until) VALUES ($1, $2)', [villain.id, new Date(clock.now().getTime() + 60 * MIN)]);
    const giver = await slimeAt(cell);
    await give(giver, 'coin_copper', 30);
    await give(giver, 'coin_copper', 5);
    const targets = await questService.bountyTargets(database, giver.house_id, clock.now());
    expect(targets.map((t) => t.id)).toContain(villain.id);
    const { quest } = await database.transaction((db) => questService.post(db, giver, {
      template: 'bounty', params: { target: villain.id, n: 1 }, rewardCoin: 'coin_copper', rewardAmount: 20, days: 3, repeats: 1, now: clock.now()
    }));
    expect(quest.params.name).toBe(villain.name);
    const hunter = await slimeAt(cell);
    await strong(hunter);
    await database.transaction((db) => questService.take(db, hunter, quest.id, clock.now()));
    await expect(database.transaction((db) => questService.handIn(db, hunter, quest.id, clock.now()))).rejects.toMatchObject({ code: 'not_complete' });
    await pvp.attack(hunter.id, villain.id);
    await fightToEnd(hunter);
    await database.transaction((db) => questService.handIn(db, hunter, quest.id, clock.now()));
    expect(await count(hunter, 'coin_copper')).toBe(20);
  });

  test('разбой: 30 минут, 10 % склада, тревога владельцу и повод для войны', async () => {
    const owner = await slimeAt({ q: cell.q, r: cell.r });
    const spot = (await database.query('SELECT q, r FROM cells WHERE territory_id = $1 AND NOT (q = $2 AND r = $3) LIMIT 1', [cell.territory_id, cell.q, cell.r])).rows[0];
    const st = await land.createBuilding(database, { territoryId: cell.territory_id, q: spot.q, r: spot.r, kind: 'storage', houseId: owner.house_id });
    await land.setStatus(database, st.id, 'active', { durability: BUILDINGS.storage.durability });
    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('wood', 20, 'storage', $1), ('coin_copper', 15, 'storage', $1)", [st.id]);
    const thief = await slimeAt(spot);
    await expect(activity.startBanditry(owner.id, st.id)).rejects.toMatchObject({ code: 'not_here' });
    await activity.startBanditry(thief.id, st.id);
    expect((await database.query("SELECT payload->>'key' AS k FROM outbox")).rows.map((r) => r.k)).toContain('banditry.alarm');
    const { rows: [cb] } = await database.query('SELECT * FROM casus_belli WHERE against_house_id = $1', [thief.house_id]);
    expect(cb).toMatchObject({ house_id: owner.house_id, reason: 'banditry' });
    clock.advance(31 * MIN);
    await scheduler.runOnce();
    expect(await count(thief, 'wood')).toBe(2);
    expect(await count(thief, 'coin_copper')).toBe(0); // монета — не вещь: старые монеты на складе не уносят (GDD §4.4.1)
    const left = (await database.query("SELECT type_key, quantity FROM items WHERE container_type = 'storage' AND container_id = $1 ORDER BY type_key", [st.id])).rows;
    expect(left.map((r) => Number(r.quantity))).toEqual([15, 18]);
  });

  test('чужие у построек (GDD §6.3.3): «👀 идёт» раз в час; ход разбоя в карточке и во Владениях; тревога с концом', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    const owner = await slimeAt(cell);
    process.env.ADMIN_IDS = String(owner.userId);
    const spot = (await database.query(`SELECT c.q, c.r FROM cells c WHERE c.territory_id = $1 AND c.terrain = 'meadow'
      AND NOT (c.q = $2 AND c.r = $3) ORDER BY c.q DESC, c.r DESC LIMIT 1`, [cell.territory_id, cell.q, cell.r])).rows[0];
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [owner.id, spot.q, spot.r]);
    const manor = await land.createBuilding(database, { territoryId: cell.territory_id, q: spot.q, r: spot.r, kind: 'manor', houseId: owner.house_id });
    await land.setStatus(database, manor.id, 'active', { durability: BUILDINGS.manor.durability });
    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('stone', 30, 'storage', $1)", [manor.id]);
    const movement = createMovementService({ database, clock });
    const toOwner = async (key) => (await database.query("SELECT payload FROM outbox WHERE chat_id = $1 AND payload->>'key' = $2 ORDER BY id", [owner.userId, key])).rows.map((r) => r.payload);

    // Чужой идёт к клетке усадьбы — сообщение хозяину; повтор в течение часа — тишина.
    const thief = await slimeAt(cell);
    await database.query("UPDATE houses SET name = 'Тихони' WHERE id = $1", [thief.house_id]);
    await movement.startMove(thief.id, spot);
    let msgs = await toOwner('intruders.approach');
    expect(msgs).toHaveLength(1);
    expect(msgs[0].params).toMatchObject({ name: thief.name, house: 'Тихони' });
    expect(msgs[0].params.min).toBeGreaterThan(0);
    const { renderMessage } = require('../../src/worker/sender');
    expect(renderMessage(msgs[0], 'ru')).toContain(`👀 ${thief.name} из рода «Тихони» идёт к твоей постройке «Усадьба»`);
    await movement.stop(thief.id);
    await movement.startMove(thief.id, spot);
    expect(await toOwner('intruders.approach')).toHaveLength(1);
    await movement.stop(thief.id);
    clock.advance(61 * MIN);
    await movement.startMove(thief.id, spot);
    expect(await toOwner('intruders.approach')).toHaveLength(2);
    await movement.stop(thief.id);
    // Слайм своей страны (вассал, господин) — без сообщения (решение владельца 2026-12-18).
    clock.advance(61 * MIN);
    await database.query('UPDATE houses SET liege_house_id = $2 WHERE id = $1', [thief.house_id, owner.house_id]);
    await movement.startMove(thief.id, spot);
    expect(await toOwner('intruders.approach')).toHaveLength(2);
    await movement.stop(thief.id);
    await database.query('UPDATE houses SET liege_house_id = NULL WHERE id = $1', [thief.house_id]);
    // Свой слайм — без сообщения.
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [owner.id, cell.q, cell.r]);
    await movement.startMove(owner.id, spot);
    expect(await toOwner('intruders.approach')).toHaveLength(2);
    await movement.stop(owner.id);
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [owner.id, spot.q, spot.r]);

    // Разбой: тревога — с концом; хозяин видит ход в карточке усадьбы и во Владениях.
    await database.query('UPDATE slimes SET q = $2, r = $3, activity = NULL WHERE id = $1', [thief.id, spot.q, spot.r]);
    await activity.startBanditry(thief.id, manor.id);
    const [alarm] = await toOwner('banditry.alarm');
    expect(renderMessage(alarm, 'ru')).toContain('— закончит через ~30 мин');
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    registerHoldingsHandlers(bot, { database, ...screen });
    const c = createCtx(owner.userId);
    await bot.sendCallback(c, `h:bd:${manor.id}`);
    expect(c.out.edits.at(-1).text).toMatch(new RegExp(`🚨 Грабит ${thief.name} из рода «Тихони» — ещё \\d+:\\d\\d`));
    await bot.sendCallback(c, 'ho:o');
    expect(c.out.edits.at(-1).text).toContain(`🚨 Грабит ${thief.name} из рода «Тихони» — ещё`);
    clock.advance(31 * MIN);
    await scheduler.runOnce();
    await bot.sendCallback(c, `h:bd:${manor.id}`);
    expect(c.out.edits.at(-1).text).not.toContain('🚨 Грабит');

    // /admin_intruder: синтаксис; go — «👀 идёт»; raid — разбой Мишени.
    registerAdminHandlers(bot, { database, movement, activity });
    const send = async (arg) => { c.match = arg; await bot.sendCommand(c, 'admin_intruder'); return c.out.replies.at(-1).text; };
    expect(await send('nonsense')).toContain('/admin_intruder raid');
    await database.query('UPDATE users SET selected_slime_id = $2 WHERE user_id = $1', [owner.userId, owner.id]);
    const before = (await toOwner('intruders.approach')).length;
    expect(await send('')).toContain('Мишень идёт к твоей постройке «Усадьба»');
    expect(await toOwner('intruders.approach')).toHaveLength(before + 1);
    expect(await send('go')).toContain('Мишень идёт'); // повтор — «раз в час» сброшен
    expect(await toOwner('intruders.approach')).toHaveLength(before + 2);
    expect(await send('raid')).toContain('Мишень грабит');
    expect(await toOwner('banditry.alarm')).toHaveLength(2);
    await bot.sendCallback(c, `h:bd:${manor.id}`);
    expect(c.out.edits.at(-1).text).toContain('🚨 Грабит Мишень из рода «🎯 Мишень» — ещё');
    clock.advance(31 * MIN);
    await scheduler.runOnce();
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [owner.id, starter.q, starter.r]);
    expect(await send('')).toContain('стартовой зоне');
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id = $1", [manor.id]);
    await database.query("UPDATE slimes SET name = 'Мишень-' || id WHERE name = 'Мишень'"); // имя мишени — другим админам
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('разбой склада усадьбы (GDD §3.9.4): как склад рода — 10 % добычи', async () => {
    const owner = await slimeAt({ q: cell.q, r: cell.r });
    const spot = (await database.query('SELECT q, r FROM cells WHERE territory_id = $1 AND NOT (q = $2 AND r = $3) OFFSET 1 LIMIT 1', [cell.territory_id, cell.q, cell.r])).rows[0];
    const manor = await land.createBuilding(database, { territoryId: cell.territory_id, q: spot.q, r: spot.r, kind: 'manor', houseId: owner.house_id });
    await land.setStatus(database, manor.id, 'active', { durability: BUILDINGS.manor.durability });
    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('stone', 30, 'storage', $1)", [manor.id]);
    const thief = await slimeAt(spot);
    await activity.startBanditry(thief.id, manor.id);
    clock.advance(31 * MIN);
    await scheduler.runOnce();
    expect(await count(thief, 'stone')).toBe(3);
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id = $1", [manor.id]);
  });

  test('разбой в стартовой зоне невозможен: ни склад шалаша, ни стройка, ни кнопки (баг 2026-12-11)', async () => {
    const owner = await slimeAt(starter);
    const terr = (await world.getCellInfo(database, starter.q, starter.r)).territory_id;
    const hut = await land.createBuilding(database, { territoryId: terr, q: starter.q, r: starter.r, kind: 'hut', houseId: owner.house_id });
    await land.setStatus(database, hut.id, 'active', { durability: BUILDINGS.hut.durability });
    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('herbs', 20, 'storage', $1)", [hut.id]);
    const site = await land.createBuilding(database, { territoryId: terr, q: starter.q, r: starter.r, kind: 'hut', houseId: owner.house_id });
    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('herbs', 10, 'site', $1)", [site.id]);
    const thief = await slimeAt(starter);
    await expect(activity.startBanditry(thief.id, hut.id)).rejects.toMatchObject({ code: 'starter_zone' });
    await expect(activity.startBanditry(thief.id, site.id)).rejects.toMatchObject({ code: 'starter_zone' });
    expect((await database.query("SELECT payload->>'key' AS k FROM outbox")).rows.map((r) => r.k)).not.toContain('banditry.alarm');
    expect((await database.query('SELECT count(*)::int AS n FROM casus_belli WHERE against_house_id = $1', [thief.house_id])).rows[0].n).toBe(0);

    // Разбой, начатый до исправления, при завершении ничего не уносит.
    const eventId = await events.scheduleEvent(database, { type: activity.ACTIVITY_EVENT, dueAt: new Date(clock.now().getTime() + 30 * MIN), payload: { slimeId: thief.id } });
    await players.updateSlimeState(database, thief.id, {
      q: starter.q, r: starter.r, activity: { type: 'banditry', buildingId: Number(hut.id), kind: 'hut', minutes: 30, started_at: clock.now().toISOString() }, activityEventId: eventId
    });
    clock.advance(31 * MIN);
    await scheduler.runOnce();
    expect(await count(thief, 'herbs')).toBe(0);
    expect(Number((await database.query("SELECT sum(quantity) AS n FROM items WHERE container_type = 'storage' AND container_id = $1", [hut.id])).rows[0].n)).toBe(20);

    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    registerLandHandlers(bot, { database, activity, ...screen });
    registerPvpHandlers(bot, { database, activity, pvp, ...screen });
    const ctx = createCtx(thief.userId);
    await bot.sendCallback(ctx, `h:bd:${hut.id}`);
    expect(ctx.out.edits.at(-1).text).toContain('Шалаш');
    expect(buttons(ctx.out.edits.at(-1).extra)).not.toContain(`p:pl:${hut.id}`);
    await bot.sendCallback(ctx, `l:s:${site.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).not.toContain(`p:pl:${site.id}`);
    await bot.sendCallback(ctx, `p:pl:${hut.id}`);
    expect(ctx.out.answers.at(-1)).toMatchObject({ text: 'Стартовая зона безопасна: здесь нельзя грабить.' });
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id IN ($1, $2)", [hut.id, site.id]);
  });

  test('/admin_bandit_target: чужой шалаш-мишень на клетке слайма; одна на админа; кнопка «Разграбить» только вне стартовой зоны', async () => {
    const me = await slimeAt(starter);
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = String(me.userId);
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    registerLandHandlers(bot, { database, activity, ...screen });
    registerPvpHandlers(bot, { database, activity, pvp, ...screen });
    registerAdminHandlers(bot, { database });
    const c = createCtx(me.userId);
    const send = async (arg) => { c.match = arg; await bot.sendCommand(c, 'admin_bandit_target'); return c.out.replies.at(-1).text; };
    const targets = async () => (await database.query(
      "SELECT b.* FROM buildings b JOIN houses h ON h.id = b.house_id WHERE h.user_id = $1 AND b.status NOT IN ('ruined', 'cancelled')", [-me.userId]
    )).rows;

    expect(await send('nonsense')).toContain('/admin_bandit_target site');
    expect(await send('')).toContain('стартовая зона — «🗡 Разграбить» быть не должно');
    const [hut] = await targets();
    expect(hut).toMatchObject({ kind: 'hut', status: 'active', q: starter.q, r: starter.r });
    await bot.sendCallback(c, `h:bd:${hut.id}`);
    expect(buttons(c.out.edits.at(-1).extra)).not.toContain(`p:pl:${hut.id}`);

    expect(await send('site')).toContain('Стройка чужого шалаша');
    const [site] = await targets();
    expect(site).toMatchObject({ status: 'site' });
    expect((await land.getBuilding(database, hut.id)).status).toBe('ruined');
    await bot.sendCallback(c, `l:s:${site.id}`);
    expect(buttons(c.out.edits.at(-1).extra)).not.toContain(`p:pl:${site.id}`);

    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [me.id, cell.q, cell.r]);
    expect(await send('')).toContain('вне стартовой зоны');
    const open = await targets();
    expect(open).toHaveLength(1);
    await bot.sendCallback(c, `h:bd:${open[0].id}`);
    expect(buttons(c.out.edits.at(-1).extra)).toContain(`p:pl:${open[0].id}`);
    await bot.sendCallback(c, `p:pl:${open[0].id}`);
    clock.advance(31 * MIN);
    await scheduler.runOnce();
    expect(await count(me, 'herbs')).toBe(1);

    const stranger = createCtx(me.userId + 1);
    stranger.match = '';
    await bot.sendCommand(stranger, 'admin_bandit_target');
    expect(stranger.out.replies).toHaveLength(0);
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id = $1", [open[0].id]);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('экраны: «Напасть» в 🔨 Делах (не на карте), бой кнопками; запрет ПК в доступе земли', async () => {
    const a = await slimeAt(cell);
    const b = await slimeAt(cell, { afk: true });
    await strong(a);
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    registerPvpHandlers(bot, { database, activity, pvp, ...screen });
    const ctx = createCtx(a.userId);
    await bot.sendCallback(ctx, 'm:map');
    expect(buttons(ctx.out.edits[0].extra)).not.toContain('p:list');
    expect(buttons(ctx.out.edits[0].extra)).toContain('t:list'); // обмен остался на карте
    await bot.sendCallback(ctx, 'm:work');
    expect(buttons(ctx.out.edits[1].extra)).toContain('p:list');
    await bot.sendCallback(ctx, 'p:list');
    expect(buttons(ctx.out.edits[2].extra)).toContain(`p:a:${b.id}`);
    expect(buttons(ctx.out.edits[2].extra)).toContain('m:work');
    await bot.sendCallback(ctx, `p:a:${b.id}`);
    expect(buttons(ctx.out.replies[0].extra)).toEqual(['p:melee', 'p:ranged', 'p:block', 'p:flee']);
    await bot.sendCallback(ctx, 'p:melee');
    expect(ctx.out.edits[ctx.out.edits.length - 1].text).toContain('Раунд 2');
    // В бою слайм занят — «Напасть» в Делах нет.
    await bot.sendCallback(ctx, 'm:work');
    expect(buttons(ctx.out.edits.at(-1).extra)).not.toContain('p:list');

    await land.setOwner(database, cell.territory_id, a.house_id, clock.now());
    await bot.sendCallback(ctx, 'p:pk');
    expect((await land.getTerritory(database, cell.territory_id)).pk_forbidden).toBe(true);
  });

  test('род соперника в списке «Напасть» и в заголовке боя; без имени — «безфамильный» (GDD §6.3.1)', async () => {
    // Своя клетка: на общей уже больше 20 слаймов из других тестов.
    const here = (await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND c.terrain = 'meadow' AND NOT EXISTS (SELECT 1 FROM slimes s WHERE s.q = c.q AND s.r = c.r)
      ORDER BY c.q DESC, c.r DESC LIMIT 1`)).rows[0];
    const a = await slimeAt(here);
    const b = await slimeAt(here, { afk: true });
    const c = await slimeAt(here, { afk: true });
    await database.query("UPDATE houses SET name = 'Липкие <Б>' WHERE id = $1", [b.house_id]);
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    registerPvpHandlers(bot, { database, activity, pvp, ...screen });
    const ctx = createCtx(a.userId);
    await bot.sendCallback(ctx, 'p:list');
    const kb = ctx.out.edits.at(-1).extra.reply_markup.inline_keyboard.flat();
    expect(kb.find((x) => x.callback_data === `p:a:${b.id}`).text).toBe(`⚔️ ${b.name} (род «Липкие <Б>»)`);
    expect(kb.find((x) => x.callback_data === `p:a:${c.id}`).text).toBe(`⚔️ ${c.name} (безфамильный)`);
    await bot.sendCallback(ctx, `p:a:${b.id}`);
    expect(ctx.out.replies.at(-1).text.split('\n')[0]).toBe(`⚔️ <b>${a.name}</b> против <b>${b.name}</b> (род «Липкие &lt;Б&gt;»)`);
    // Жертве — род нападающего: безымянный → «безфамильный».
    const toB = (await database.query("SELECT payload FROM outbox WHERE chat_id = $1 AND kind = 'pvp' ORDER BY id DESC LIMIT 1", [b.userId])).rows[0];
    expect(toB.payload.pvp.themHouse).toBeNull();
    const { renderPvp } = require('../../src/handlers/pvp-view');
    const { translate } = require('../../src/locales');
    expect(renderPvp((k, p) => translate('ru', k, p), toB.payload.pvp).text.split('\n')[0]).toBe(`⚔️ <b>${b.name}</b> против <b>${a.name}</b> (безфамильный)`);
    await fightToEnd(a);
  });

  test('/admin_house_name: снять и вернуть имя своего рода; экран слайма — « · безфамильный»; чужой род не трогает', async () => {
    const me = await slimeAt(cell);
    const other = await slimeAt(cell);
    await database.query("UPDATE houses SET name = 'Чужие' WHERE id = $1", [other.house_id]);
    await database.query("UPDATE houses SET name = 'Слизни' WHERE id = $1", [me.house_id]);
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = String(me.userId);
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    registerPvpHandlers(bot, { database, activity, pvp, ...screen });
    registerAdminHandlers(bot, { database });
    const c = createCtx(me.userId);
    const send = async (arg) => { c.match = arg; await bot.sendCommand(c, 'admin_house_name'); return c.out.replies.at(-1).text; };
    const nameOf = async (id) => (await database.query('SELECT name FROM houses WHERE id = $1', [id])).rows[0].name;

    expect(await send('')).toContain('/admin_house_name off');
    expect(await send('off')).toBe('🏷 Имя рода «Слизни» снято: род безфамильный. Вернуть: /admin_house_name Слизни');
    expect(await nameOf(me.house_id)).toBeNull();
    expect(await send('off')).toBe('🏷 У рода и так нет имени — он безфамильный.');
    expect(await nameOf(other.house_id)).toBe('Чужие');
    await bot.sendCallback(c, 'm:slime');
    expect(c.out.edits.at(-1).text.split('\n')[0]).toContain(`${me.name}</b> · безфамильный`);

    expect(await send('Чужие')).toContain('уже у другого рода');
    expect(await send('Слизни')).toBe('🏷 Род теперь зовётся «Слизни».');
    expect(await send('Слизни')).toBe('🏷 Род теперь зовётся «Слизни».');
    expect(await nameOf(me.house_id)).toBe('Слизни');
    await bot.sendCallback(c, 'm:slime');
    expect(c.out.edits.at(-1).text.split('\n')[0]).toContain('· род «Слизни»');

    // Не админ — команда молчит.
    const stranger = createCtx(other.userId);
    stranger.match = 'off';
    await bot.sendCommand(stranger, 'admin_house_name');
    expect(stranger.out.replies).toHaveLength(0);
    expect(await nameOf(other.house_id)).toBe('Чужие');
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_pvp_target: мишень на клетке слайма, одна на админа; fled — на неё не напасть, me — сам не нападает; строки в Слайме и Делах', async () => {
    const me = await slimeAt(cell);
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = String(me.userId);
    const bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    registerPvpHandlers(bot, { database, activity, pvp: createPvpService({ database, clock: { now: () => new Date() }, activity, combat: createCombatService({ database, clock, rng: zeroRng }), rng: zeroRng }), ...screen });
    registerAdminHandlers(bot, { database });
    const c = createCtx(me.userId);
    const send = async (arg) => { c.match = arg; await bot.sendCommand(c, 'admin_pvp_target'); return c.out.replies.at(-1).text; };
    const targets = async () => (await database.query(
      'SELECT s.* FROM slimes s JOIN houses h ON h.id = s.house_id WHERE h.user_id = $1', [-me.userId]
    )).rows;

    expect(await send('nonsense')).toContain('/admin_pvp_target fled');
    expect(await send('')).toContain('вне стартовой зоны — «⚔️ Напасть» в «🔨 Делах» должна быть');
    let [t] = await targets();
    expect(t).toMatchObject({ q: me.q, r: me.r, state: 'alive', afk: false, fled_until: null });
    await bot.sendCallback(c, 'm:work');
    expect(buttons(c.out.edits.at(-1).extra)).toContain('p:list');

    // fled: мишень «только что сбежала» — нападение отказом с остатком секунд.
    expect(await send('fled')).toContain('минуту на неё нельзя напасть');
    expect(await targets()).toHaveLength(1);
    await bot.sendCallback(c, `p:a:${t.id}`);
    expect(c.out.answers.at(-1)).toMatchObject({ show_alert: true });
    expect(c.out.answers.at(-1).text).toMatch(/Мишень только что сбежал из боя — напасть можно через (59|60) сек/);

    // me: сам «только что сбежал» — строка в Слайме и Делах, нападать нельзя.
    await send('me');
    [t] = await targets();
    expect(t.fled_until).toBeNull();
    await bot.sendCallback(c, `p:a:${t.id}`);
    expect(c.out.answers.at(-1).text).toContain('Твой слайм только что сбежал из боя');
    await bot.sendCallback(c, 'm:work');
    expect(c.out.edits.at(-1).text).toContain('🏃 Сбежал из боя');
    await bot.sendCallback(c, 'm:slime');
    expect(c.out.edits.at(-1).text).toContain('🏃 Сбежал из боя');

    // Повтор без аргумента снимает защиту — бой начинается; мишень в бою — команда просит подождать.
    await send('');
    expect((await players.getSlime(database, me.id)).fled_until).toBeNull();
    await bot.sendCallback(c, `p:a:${t.id}`);
    expect((await players.getSlime(database, t.id)).activity).toMatchObject({ type: 'pvp' });
    expect(await send('')).toContain('Мишень сейчас в бою');

    // Мишень погибла — повтор воскрешает и переносит к слайму.
    await database.query("UPDATE slimes SET state = 'dead', activity = NULL, q = $2 WHERE id = $1", [t.id, me.q + 1]);
    await database.query('UPDATE slimes SET activity = NULL WHERE id = $1', [me.id]);
    await send('');
    expect((await players.getSlime(database, t.id))).toMatchObject({ state: 'alive', q: me.q, activity: null });

    // nameless: род мишени без имени — в списке «(безфамильный)»; повтор без аргумента возвращает имя.
    const houseName = async () => (await database.query('SELECT name FROM houses WHERE user_id = $1', [-me.userId])).rows[0].name;
    // Пустая клетка: в списке «Напасть» не больше 20 слаймов, а на общей их больше.
    const empty = (await database.query(`SELECT c.q, c.r FROM cells c JOIN territories tr ON tr.id = c.territory_id
      WHERE NOT tr.is_starter_zone AND c.terrain = 'meadow' AND NOT EXISTS (SELECT 1 FROM slimes s WHERE s.q = c.q AND s.r = c.r)
      ORDER BY c.q, c.r LIMIT 1`)).rows[0];
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [me.id, empty.q, empty.r]);
    expect(await send('nameless')).toContain('«(безфамильный)»');
    expect(await houseName()).toBeNull();
    expect(await send('nameless')).toContain('«(безфамильный)»'); // идемпотентно
    await bot.sendCallback(c, 'p:list');
    const label = () => c.out.edits.at(-1).extra.reply_markup.inline_keyboard.flat().find((x) => x.callback_data === `p:a:${t.id}`).text;
    expect(label()).toBe('⚔️ Мишень (безфамильный)');
    await send('');
    expect(await houseName()).toMatch(/^🎯 Мишень/);
    await bot.sendCallback(c, 'p:list');
    expect(label()).toMatch(/^⚔️ Мишень \(род «🎯 Мишень/);

    // В стартовой зоне — подсказка, что кнопки быть не должно.
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [me.id, starter.q, starter.r]);
    expect(await send('')).toContain('стартовая зона — «⚔️ Напасть» в «🔨 Делах» быть не должно');
    await bot.sendCallback(c, 'm:work');
    expect(buttons(c.out.edits.at(-1).extra)).not.toContain('p:list');
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('«Поручения» на стенде: /admin_bandit_target site — сдача на чужую стройку; /admin_serenade — серенада мишени (GDD §5.2)', async () => {
    const me = await slimeAt(starter);
    const prevAdmins = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = String(me.userId);
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLandHandlers(bot, { database, activity, ...screen });
    const afk = require('../../src/services/afkService').createAfkService({ database, clock, movement, activity, combat: createCombatService({ database, clock, rng: zeroRng }) });
    registerAdminHandlers(bot, { database, afk });
    const c = createCtx(me.userId);
    const cmd = async (name, arg = '') => { c.match = arg; await bot.sendCommand(c, name); return c.out.replies.at(-1).text; };
    const questing = async () => (await items.getSkill(database, me.id, 'questing')).practice;

    // Чужая стройка: сдать траву — практика «Поручений».
    await cmd('admin_bandit_target', 'site');
    const { rows: [site] } = await database.query(
      "SELECT b.id FROM buildings b JOIN houses h ON h.id = b.house_id WHERE h.user_id = $1 AND b.status = 'site'", [-me.userId]
    );
    await give(me, 'herbs', 5);
    await bot.sendCallback(c, `l:dla:${site.id}`);
    expect(c.out.answers.at(-1)).toContain('Сдано на чужую стройку');
    const afterDeliver = await questing();
    expect(afterDeliver).toBeGreaterThan(0);

    // Серенада: без чужих на клетке — подсказка; с мишенью — сообщение адресату и практика.
    expect(await cmd('admin_serenade', 'x')).toContain('Синтаксис: /admin_serenade');
    // Слаймы прошлых проверок стоят на той же клетке — убираем их со сцены.
    await database.query("UPDATE slimes SET state = 'dead' WHERE id <> $1 AND q = $2 AND r = $3", [me.id, starter.q, starter.r]);
    expect(await cmd('admin_serenade')).toContain('/admin_pvp_target');
    // Имя слайма уникально: мишень прошлой проверки (другой админ) — переименовываем.
    await database.query("UPDATE slimes SET name = 'Мишень ' || id WHERE name = 'Мишень'");
    await cmd('admin_pvp_target');
    const done = await cmd('admin_serenade');
    expect(done).toContain('🎵 Серенада спета: Мишень');
    expect(await questing()).toBeGreaterThan(afterDeliver);
    expect(done).toContain(`: ${Math.floor((await items.getSkill(database, me.id, 'questing')).practice)}.`);
    const { rows: msgs } = await database.query("SELECT chat_id FROM outbox WHERE payload->>'key' = 'autoplay.serenade_variant'");
    expect(msgs.map((m) => Number(m.chat_id))).toEqual([-me.userId]);
    // me — мишень поёт выбранному: серенада приходит админу (увидеть варианты текста, пожелание 2026-12-13).
    const practiceBefore = await questing();
    expect(await cmd('admin_serenade', 'me')).toContain('🎵 Мишень спел серенаду вашему выбранному слайму');
    const { rows: mine } = await database.query(
      "SELECT payload FROM outbox WHERE payload->>'key' = 'autoplay.serenade_variant' AND chat_id = $1", [me.userId]
    );
    expect(mine).toHaveLength(1);
    expect(mine[0].payload.params.singer).toContain('Мишень');
    expect(await questing()).toBe(practiceBefore);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });
});
