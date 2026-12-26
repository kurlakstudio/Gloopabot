// Характеры самоиграйки, вторая волна (GDD §3.5.7): провалы, серенады, «Весточка от слайма».
// Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createCombatService } = require('../../src/services/combatService');
const { createAfkService } = require('../../src/services/afkService');
const { createScheduler } = require('../../src/worker/scheduler');
const { ensurePlayer } = require('../../src/services/playerService');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { minutesToMs } = require('../../src/sim/time');
const { BACKGROUND_NOOP } = require('../utils/background-events');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const MIN = minutesToMs(1);
const zero = { next: () => 0 };

describeDb('самоиграйка: характеры второй волны (PostgreSQL)', () => {
  let clock;
  let afk;
  let scheduler;
  let meadow;
  let bank;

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
    meadow = (await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE c.terrain = 'meadow' AND t.is_starter_zone ORDER BY abs(c.q) + abs(c.r) LIMIT 1`)).rows[0];
    bank = (await database.query(`SELECT c.q, c.r FROM cells c WHERE c.terrain = 'riverbank' ORDER BY abs(c.q) + abs(c.r) LIMIT 1`)).rows[0];
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  /** Сервисы; rng — бросок занятий и боя; random — бросок характера (храп, роняет, сувенир…). */
  function setup(random = () => 0, start = '2026-12-08T12:00:00Z') {
    clock = createFakeClock(start); // журнал пишет время базы — тестам с лимитами по журналу нужны реальные часы
    const movement = createMovementService({ database, clock, random });
    const activity = createActivityService({ database, clock, rngFor: () => zero });
    const combat = createCombatService({ database, clock, rng: zero });
    afk = createAfkService({ database, clock, movement, activity, combat, random });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: {
        ...BACKGROUND_NOOP,
        [movement.STEP_EVENT]: movement.handleStepEvent,
        [activity.ACTIVITY_EVENT]: activity.handleActivityEvent,
        [combat.TURN_EVENT]: combat.handleTurnEvent,
        [combat.REVIVE_EVENT]: combat.handleReviveEvent,
        [combat.SEARCH_EVENT]: combat.handleSearchEvent,
        [afk.THINK_EVENT]: afk.handleThinkEvent
      }
    });
    return { movement, activity, combat };
  }

  beforeEach(async () => {
    await database.query("UPDATE slimes SET state = 'alive' WHERE state = 'dead'");
    await database.query('UPDATE slimes SET afk = false, autoplay_since = NULL, activity = NULL, activity_event_id = NULL');
    await database.query('DELETE FROM scheduled_events');
    await database.query('DELETE FROM outbox');
  });

  let nextUser = 31000;
  async function autoSlime(cell, temperament) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query(`UPDATE slimes SET q = $2, r = $3, temperament = $4, fatigue = 0, food_slots = $5,
      autoplay_since = $6, autoplay_state = $7 WHERE id = $1`,
    [slime.id, cell.q, cell.r, temperament, JSON.stringify(['berries', 'fried_fish', 'flatbread'].map((food) => ({ food, quality: 3, eaten_at: clock.now().toISOString() }))),
      clock.now(), JSON.stringify({ origin: { q: cell.q, r: cell.r } })]);
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  async function run(minutes) {
    for (let t = 0; t < minutes; t++) {
      clock.advance(MIN);
      while (await scheduler.runOnce()) { /* созревшие события */ }
    }
  }
  const journal = async (slimeId, type) => (await database.query(
    'SELECT params FROM journal_entries WHERE slime_id = $1 AND type = $2 ORDER BY id', [slimeId, type])).rows;
  const outboxOf = async (userId) => (await database.query('SELECT payload FROM outbox WHERE chat_id = $1 ORDER BY id', [userId])).rows.map((r) => r.payload);

  test('😴 Соня: спит и без усталости; храп будит зверя — бой спросонья', async () => {
    setup(() => 0.99); // без храпа
    const s = await autoSlime(meadow, 'sleepy');
    expect(await afk.autoplayThink(s, clock.now())).toBe('autoplay:nap');
    expect((await players.getSlime(database, s.id)).activity).toMatchObject({ type: 'sleep', minutes: 60 });
    setup(() => 0); // храп
    const t = await autoSlime(meadow, 'sleepy');
    await afk.autoplayThink(t, clock.now());
    expect((await players.getSlime(database, t.id)).activity).toMatchObject({ type: 'fight', tactic: 'block', afk: true });
    expect(await journal(t.id, 'autoplay.snore')).toHaveLength(1);
  });

  test('🐹 Хомяк: добывает сверх сумки; с перегрузом роняет стопку на шаге', async () => {
    setup(() => 0);
    const h = await autoSlime(meadow, 'hamster');
    await items.addToInventory(database, h.id, { typeKey: 'stone', quantity: 10 }); // 30 кг — полна
    await afk.autoplayThink(await players.getSlime(database, h.id), clock.now());
    const act = (await players.getSlime(database, h.id)).activity;
    expect(act).toMatchObject({ type: 'gather', overfill: true });
    await run(30);
    expect((await items.overloadOf(database, h.id)).over).toBe(true);
    const before = (await items.listInventory(database, h.id)).length;
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL, autoplay_state = $2 WHERE id = $1',
      [h.id, JSON.stringify({ origin: { q: h.q, r: h.r }, next_wander_at: null })]);
    const { movement } = setup(() => 0);
    const n = (await database.query('SELECT q, r FROM cells WHERE terrain = $1 AND abs(q - $2) + abs(r - $3) = 1 LIMIT 1', ['meadow', h.q, h.r])).rows[0];
    await movement.startMove(h.id, n);
    await run(60);
    const dropped = await journal(h.id, 'autoplay.dropped');
    expect(dropped.length).toBeGreaterThanOrEqual(1);
    expect(dropped[0].params.item).toBeTruthy();
  });

  test('🎣 Рыбак: у воды — в реку (+15 усталости) и хлам вместо рыбы', async () => {
    setup(() => 0);
    const f = await autoSlime(bank, 'fisher');
    expect(await afk.autoplayThink(f, clock.now())).toBe('autoplay:gather');
    await run(60);
    expect((await journal(f.id, 'autoplay.river')).length).toBeGreaterThanOrEqual(1); // rng 0 — каждый заброс
    const junk = await journal(f.id, 'autoplay.junk');
    expect(junk.length).toBeGreaterThan(0);
    expect(['boot', 'seaweed', 'rusty_can']).toContain(junk[0].params.item);
    expect((await items.countByType(database, f.id)).fish || 0).toBe(0);
  });

  test('⚔️ Задира: без зверей бьётся с пнём; пень не бьёт, бой — 10 раундов «по очкам»', async () => {
    setup(() => 0);
    const grove = (await database.query("SELECT q, r FROM cells WHERE terrain = 'grove' ORDER BY abs(q) + abs(r) LIMIT 1")).rows[0];
    const b0 = await autoSlime(grove, 'brawler');
    await database.query('UPDATE slimes SET hp = 500, hp_at = $2 WHERE id = $1', [b0.id, clock.now()]); // здоровье полное — есть охота драться
    const b = await players.getSlime(database, b0.id);
    expect(await afk.autoplayThink(b, clock.now())).toBe('autoplay:stump');
    expect((await players.getSlime(database, b.id)).activity).toMatchObject({ type: 'fight', monster: 'stump' });
    const hp0 = Number((await players.getSlime(database, b.id)).hp);
    await run(30);
    const after = await players.getSlime(database, b.id);
    expect(Number(after.hp)).toBeGreaterThanOrEqual(Math.min(hp0, 500) - 1e-6); // пень не бьёт
    expect((await journal(b.id, 'fight.fled')).length).toBeGreaterThanOrEqual(1); // ушёл «по очкам» и полез снова
    expect((await journal(b.id, 'fight.fled'))[0].params.loot).toEqual([{ typeKey: 'wood', quantity: 1 }]); // продержался — 1 дерево
    expect((await journal(b.id, 'autoplay.stump')).length).toBeGreaterThanOrEqual(1);
  });

  test('⚔️ Задира: дичь выбита — бьётся с пнём, а не ищет зверя по кругу (баг 2026-12-12: «Скрытность» 0 → 64 за ночь)', async () => {
    const reserves = require('../../src/repositories/reserves');
    const { GAME } = require('../../src/constants/world');
    setup(() => 0);
    const { territory_id: tid } = (await database.query('SELECT territory_id FROM cells WHERE q = $1 AND r = $2', [meadow.q, meadow.r])).rows[0];
    const game = await reserves.lockReserve(database, tid, GAME.resource);
    const b0 = await autoSlime(meadow, 'brawler');
    await database.query('UPDATE slimes SET hp = 500, hp_at = $2 WHERE id = $1', [b0.id, clock.now()]);
    // Регрессия: дичь есть — Задира охотится.
    expect(await afk.autoplayThink(await players.getSlime(database, b0.id), clock.now())).toBe('autoplay:hunt');
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [b0.id]);
    await database.query('DELETE FROM scheduled_events');
    try {
      await reserves.setReserve(database, tid, GAME.resource, 0, { depletedAt: clock.now() });
      expect(await afk.autoplayThink(await players.getSlime(database, b0.id), clock.now())).toBe('autoplay:stump');
      expect((await players.getSlime(database, b0.id)).activity).toMatchObject({ type: 'fight', monster: 'stump' });
      await run(60);
      expect(Number((await items.getSkill(database, b0.id, 'stealth')).practice)).toBe(0);
      expect((await journal(b0.id, 'hunt.miss')).filter((e) => e.params.reason === 'depleted')).toHaveLength(0);
    } finally {
      await reserves.setReserve(database, tid, GAME.resource, game.amount);
    }
  });

  test('⚔️ Задира: ход игрока в бою с пнём выключает самоиграйку — бой его, новый пень не начинается (баг 2026-12-12)', async () => {
    const { manualTakeover } = require('../../src/handlers/manual-takeover');
    const { createCtx } = require('../utils/fake-bot');
    const { combat } = setup(() => 0);
    const grove = (await database.query("SELECT q, r FROM cells WHERE terrain = 'grove' ORDER BY abs(q) + abs(r) LIMIT 1")).rows[0];
    const b0 = await autoSlime(grove, 'brawler');
    await database.query('UPDATE slimes SET hp = 500, hp_at = $2, stamina = 0, stamina_at = $2 WHERE id = $1', [b0.id, clock.now()]);
    await afk.autoplayThink(await players.getSlime(database, b0.id), clock.now());
    // Регрессия: без игрока Задира бьётся с пнём бой за боем (так задумано, GDD §3.5.7).
    await run(30);
    expect((await players.getSlime(database, b0.id)).activity).toMatchObject({ type: 'fight', monster: 'stump', afk: true });
    // Ход без отключения самоиграйки (воркер, тактика) бой не отдаёт игроку.
    await combat.act(b0.id, 'block');
    expect((await players.getSlime(database, b0.id)).activity.afk).toBe(true);

    // Игрок нажал «Натиск» в бою — это ручное действие: самоиграйка выключена, бой его.
    const ctx = { ...createCtx(b0.userId), callbackQuery: { data: 'f:melee' } };
    let passed = false;
    await manualTakeover({ database, afk })(ctx, async () => { passed = true; });
    expect(passed).toBe(true);
    expect((await players.getSlime(database, b0.id)).autoplay_since).toBeNull();
    const r = await combat.act(b0.id, 'melee');
    expect(r.outcome).toBe('continue');
    expect((await players.getSlime(database, b0.id)).activity).toMatchObject({ type: 'fight', monster: 'stump', afk: false });
    // Сбежал (rng 0 — бегство удаётся) — слайм свободен и сам в новый бой не лезет.
    expect((await combat.act(b0.id, 'flee')).outcome).toBe('fled');
    await run(30);
    const free = await players.getSlime(database, b0.id);
    expect(free.activity).toBeNull();
    expect(free.autoplay_since).toBeNull();
  });

  test('🧭 Турист: на новом месте — сувенир; шаг «не туда» — мозоли', async () => {
    setup(() => 0);
    const tr = await autoSlime(meadow, 'tourist');
    await afk.autoplayThink(tr, clock.now());
    await run(60); // шаг по лугу — 40 мин
    expect((await journal(tr.id, 'autoplay.lost')).length).toBeGreaterThanOrEqual(1);
    const souvenirs = await journal(tr.id, 'autoplay.souvenir');
    expect(souvenirs.length).toBeGreaterThanOrEqual(1);
    expect((await items.countByType(database, tr.id))[souvenirs[0].params.item]).toBeGreaterThanOrEqual(1);
  });

  test('🧪 Изобретатель: «бабах» — материалы сгорели, блюда нет', async () => {
    setup(() => 0);
    const i = await autoSlime(meadow, 'inventor');
    await items.addToInventory(database, i.id, { typeKey: 'mushrooms', quantity: 2 });
    expect(await afk.autoplayThink(i, clock.now())).toBe('autoplay:craft');
    await run(10);
    expect(await journal(i.id, 'autoplay.boom')).toHaveLength(1);
    const counts = await items.countByType(database, i.id);
    expect(counts.mushrooms || 0).toBe(0);
    expect(counts.baked_mushrooms || 0).toBe(0);
  });

  test('🎵 Менестрель: серенада чужому — одно сообщение в сутки на адресата, без кнопки запрета', async () => {
    setup(() => 0, new Date().toISOString());
    const m = await autoSlime(meadow, 'minstrel');
    const other = await autoSlime(meadow, 'glutton');
    await database.query('UPDATE slimes SET autoplay_since = NULL WHERE id = $1', [other.id]);
    // Слаймы прошлых проверок стоят на той же клетке — убираем их со сцены.
    await database.query("UPDATE slimes SET state = 'dead' WHERE id NOT IN ($1, $2)", [m.id, other.id]);
    expect(await afk.autoplayThink(m, clock.now())).toBe('autoplay:sing');
    const got = await outboxOf(other.userId);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ key: 'autoplay.serenade_variant', joke: { key: 'autoplay_serenade' } });
    expect(got[0].buttons || []).toHaveLength(0);
    // Серенада чужому — практика «Поручений» певцу (GDD §5.2), без освоения (самоиграйка).
    const questing = async () => items.getSkill(database, m.id, 'questing');
    const q1 = await questing();
    expect(Number(q1.practice)).toBeGreaterThan(0);
    expect(q1.manual_successes).toBe(0);
    // Через 4 ч певец может петь снова, но этот адресат — уже слышал за сутки: поёт пню.
    clock.advance(4 * 60 * 60000);
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [m.id]);
    expect(await afk.autoplayThink(await players.getSlime(database, m.id), clock.now())).toBe('autoplay:sing_stump');
    expect(await outboxOf(other.userId)).toHaveLength(1);
    expect(Number((await questing()).practice)).toBe(Number(q1.practice)); // пню — не в счёт
    // Через сутки — снова серенада тому же роду (запрета нет).
    clock.advance(25 * 60 * 60000);
    expect(await afk.autoplayThink(await players.getSlime(database, m.id), clock.now())).toBe('autoplay:sing');
    expect(await outboxOf(other.userId)).toHaveLength(2);
  });

  test('🐰 Трусливый охотник: плевок — и бегство со 2-го раунда; час не охотится', async () => {
    setup(() => 0);
    const c0 = await autoSlime(meadow, 'coward');
    await database.query('UPDATE slimes SET hp = 500, hp_at = $2 WHERE id = $1', [c0.id, clock.now()]);
    const c = await players.getSlime(database, c0.id);
    expect(await afk.autoplayThink(c, clock.now())).toBe('autoplay:hunt');
    await run(10);
    const fights = (await database.query("SELECT type, params FROM journal_entries WHERE slime_id = $1 AND type IN ('autoplay.fled', 'fight.fled', 'fight.won') ORDER BY id", [c.id])).rows;
    expect(fights.map((f) => f.type)).toEqual(expect.arrayContaining(['fight.fled', 'autoplay.fled']));
    expect((await journal(c.id, 'autoplay.fled'))[0].params.monster).toBeTruthy();
    const after = await players.getSlime(database, c.id);
    expect(after.autoplay_state.brave_at).toBeTruthy();
    // Через 20 мин (сыт, рядом звери) — в бой не лезет.
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [c.id]);
    clock.advance(10 * 60000);
    expect(await afk.autoplayThink(await players.getSlime(database, c.id), clock.now())).not.toBe('autoplay:hunt');
  });

  describe('🍄 Грибной плутала (2026-12-26)', () => {
    const hex = require('../../src/sim/hex');
    const { TEMPERAMENTS } = require('../../src/constants/autoplay');
    const R = TEMPERAMENTS.rambler;
    const cellAt = (c) => world.getCellInfo(database, c.q, c.r);
    /** Слайм без сытости: слоты свободны. */
    async function rambler(cell, bag = 0) {
      const s = await autoSlime(cell, 'rambler');
      await database.query("UPDATE slimes SET food_slots = '[]', stamina = 40, stamina_at = $2 WHERE id = $1", [s.id, clock.now()]);
      if (bag) await items.addToInventory(database, s.id, { typeKey: 'mushrooms', quantity: bag, quality: 1 });
      return { ...(await players.getSlime(database, s.id)), userId: s.userId };
    }
    const reload = (s) => players.getSlime(database, s.id);
    const count = async (s) => (await items.countByType(database, s.id)).mushrooms || 0;

    test('идёт к ближайшим грибам и собирает их', async () => {
      setup(() => 0.99);
      const s = await rambler(meadow);
      expect(await afk.autoplayThink(s, clock.now())).toBe('autoplay:move');
      const { target } = (await reload(s)).activity;
      expect((await cellAt(target)).terrain).toBe('grove');
      expect(hex.distance(target, s)).toBeLessThanOrEqual(R.seekRadius);
      await run(hex.distance(target, s) * 90 + 60);
      expect((await journal(s.id, 'gather.success')).some((e) => e.params.resource === 'mushrooms')).toBe(true);
    });

    test('ест сырым: видения — выносливость в ноль и слот занят; заплутал — уходит не туда в пределах радиуса', async () => {
      setup(() => 0); // rng занятий 0 — видения; бросок характера 0 — заплутал
      const s = await rambler(meadow, 3);
      expect(await afk.autoplayThink(s, clock.now())).toBe('autoplay:eat_raw');
      const sick = await reload(s);
      expect(await count(s)).toBe(2);
      expect(Number(sick.stamina)).toBe(0);
      expect(sick.food_slots).toEqual([expect.objectContaining({ food: 'mushrooms', poison: 'visions' })]);
      expect(sick.autoplay_state).toMatchObject({ stray: true });
      expect(Number((await items.getSkill(database, s.id, 'health')).practice)).toBeGreaterThan(0);
      expect(await journal(s.id, 'autoplay.visions')).toHaveLength(1);
      expect(await afk.autoplayThink(sick, clock.now())).toBe('autoplay:move');
      const lost = await reload(s);
      const { target, path } = lost.activity;
      expect(hex.distance(target, s)).toBeGreaterThanOrEqual(R.strayMin);
      expect(path.length).toBeLessThanOrEqual(R.strayMax);
      for (const c of path) expect((await cellAt(c)).is_starter_zone).toBe(true); // новичка из стартовой зоны не уводит
      expect(await journal(s.id, 'autoplay.strayed')).toEqual([{ params: { q: target.q, r: target.r } }]);
      expect(lost.autoplay_state.stray).toBeUndefined(); // одни видения — один раз
      expect(await outboxOf(s.userId)).toHaveLength(0);
      // Пока видения держатся — больше не ест и не плутает.
      await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [s.id]);
      clock.advance(40 * 60000);
      expect(await afk.autoplayThink(await reload(s), clock.now())).not.toBe('autoplay:eat_raw');
      expect(await journal(s.id, 'autoplay.strayed')).toHaveLength(1);
    });

    test('обошлось без видений: слот свободен, выносливость прежняя, плутать не идёт', async () => {
      const { activity } = setup(() => 0);
      const calm = createActivityService({ database, clock, rngFor: () => ({ next: () => 0.99 }) });
      const s = await rambler(meadow, 2);
      const item = (await items.listInventory(database, s.id)).find((i) => i.type_key === 'mushrooms');
      expect(await calm.eatRaw(s.id, item.id)).toEqual({ visions: false });
      const after = await reload(s);
      expect(after.food_slots).toEqual([]);
      expect(Number(after.stamina)).toBe(40);
      expect(await journal(s.id, 'autoplay.raw')).toHaveLength(1);
      // Игрок сырым не кормит: ни обычной едой, ни вне самоиграйки.
      await expect(activity.eat(s.id, item.id)).rejects.toMatchObject({ code: 'not_food' });
      await database.query('UPDATE slimes SET autoplay_since = NULL WHERE id = $1', [s.id]);
      await expect(calm.eatRaw(s.id, item.id)).rejects.toMatchObject({ code: 'busy' });
      expect(await count(s)).toBe(1);
    });

    test('чужая закрытая земля вокруг: не плутает и за грибами туда не идёт', async () => {
      setup(() => 0);
      const s = await rambler(meadow, 1);
      const other = await autoSlime(meadow, 'glutton');
      const { rows: before } = await database.query('SELECT id, owner_house_id, access FROM territories');
      try {
        await database.query("UPDATE territories SET owner_house_id = $1, access = 'closed'", [other.house_id]);
        await afk.autoplayThink(s, clock.now());
        expect((await reload(s)).autoplay_state.stray).toBe(true);
        await afk.autoplayThink(await reload(s), clock.now());
        expect(await journal(s.id, 'autoplay.strayed')).toHaveLength(0);
        expect((await reload(s)).activity).toBeNull();
      } finally {
        for (const t of before) await database.query('UPDATE territories SET owner_house_id = $2, access = $3 WHERE id = $1', [t.id, t.owner_house_id, t.access]);
      }
    });

    test('«Стоять здесь»: сырое не ест и не плутает; ручное действие на пути «не туда» возвращает слайма', async () => {
      const { manualTakeover } = require('../../src/handlers/manual-takeover');
      const { createCtx } = require('../utils/fake-bot');
      const { movement } = setup(() => 0);
      const back = (await database.query("SELECT q, r FROM cells WHERE terrain = 'meadow' AND abs(q - $1) + abs(r - $2) = 1 LIMIT 1", [meadow.q, meadow.r])).rows[0];
      const h = await rambler(meadow, 2);
      await database.query('UPDATE slimes SET hold = true WHERE id = $1', [h.id]);
      expect(await afk.autoplayThink(await reload(h), clock.now())).toBe('hold:wait');
      expect(await count(h)).toBe(2);

      const s = await rambler(meadow, 2);
      await afk.autoplayThink(s, clock.now());
      await afk.autoplayThink(await reload(s), clock.now());
      expect((await reload(s)).activity.type).toBe('move');
      await manualTakeover({ database, afk })({ ...createCtx(s.userId), callbackQuery: { data: 's:mv:0' } }, async () => { await movement.startMove(s.id, back); });
      const mine = await reload(s);
      expect(mine.autoplay_since).toBeNull();
      expect(mine.activity.target).toMatchObject(back); // идёт туда, куда послал игрок
    });
  });

  test('🗞 Весточка: о самом ярком провале — одна за сутки, сколько бы кругов ни прошло', async () => {
    setup(() => 0, new Date().toISOString());
    const s = await autoSlime(meadow, 'sleepy');
    await afk.autoplayThink(s, clock.now()); // храп — бой
    await database.query('DELETE FROM outbox');
    for (let i = 0; i < 8; i++) { // 8 проверок по 3 ч — сутки
      await afk.autoplayNews(clock.now());
      clock.advance(3 * 60 * 60000);
    }
    const news = await outboxOf(s.userId);
    expect(news).toHaveLength(1);
    expect(news[0]).toMatchObject({ key: 'autoplay.news_snore' });
    expect(news[0].buttons).toBeUndefined(); // без кнопки «Открыть экран»
    const { renderMessage } = require('../../src/worker/sender');
    expect(renderMessage(news[0], 'ru')).toContain('храпел');
    // Шутка — из набора провала, второй строкой (пожелание игрока 2026-12-12: «больше шуток разных»).
    expect(news[0].joke).toMatchObject({ key: 'autoplay_news_joke.snore' });
    const pool = require('../../src/locales/ru.json').autoplay_news_joke.snore;
    expect(renderMessage(news[0], 'ru').split('\n')[1]).toMatch(/^<i>.+<\/i>$/);
    expect(renderMessage(news[0], 'ru')).toContain(`<i>${pool[0]}</i>`); // random = 0 → первая шутка
    // Через сутки и с новым провалом — ещё одна.
    await database.query("INSERT INTO journal_entries (house_id, slime_id, type, params) VALUES ($1, $2, 'autoplay.stump', '{}')", [s.house_id, s.id]);
    await database.query("UPDATE journal_entries SET created_at = $2 WHERE slime_id = $1 AND type = 'autoplay.stump'", [s.id, clock.now()]);
    clock.advance(3 * 60 * 60000 + 60000); // прошлая весточка могла уйти на 1-й—2-й проверке — сутки от неё
    await afk.autoplayNews(clock.now());
    expect(await outboxOf(s.userId)).toHaveLength(2);
  });
});
