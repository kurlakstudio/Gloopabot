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
const equipment = require('../../src/sim/equipment');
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
        [combat.REVIVE_EVENT]: combat.handleReviveEvent,
        [combat.SEARCH_EVENT]: combat.handleSearchEvent
      }
    });
  });

  /** Охота целиком: поиск зверя и сразу его исход (без ожидания события). */
  const hunt = async (svc, slimeId, opts) => { const s = await svc.startHunt(slimeId, opts); return s.found ? s : svc.finishSearch(slimeId); };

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
    expect(Number(axe.durability)).toBe(equipment.fullDurability('stone_axe', axe.quality));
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
    expect(Number(worn.durability)).toBeCloseTo(Number(axe.durability) - 0.8); // рубка — 8 мин, износ 1 за 10 мин
  });

  test('качество (GDD §3.13.3): сбор — природное (rng 0 → ⚪); «Стоп» возвращает тем же качеством; ремесло не выше 🔵', async () => {
    const slime = await slimeAt(meadow);
    await activity.startGather(slime.id, 'berries');
    clock.advance(HOUR);
    await scheduler.runOnce();
    const berries = (await items.listInventory(database, slime.id)).filter((i) => i.type_key === 'berries');
    expect(berries.length).toBeGreaterThan(0);
    expect(berries.every((i) => i.quality === 1)).toBe(true);

    // Материалы разного качества: списываются худшие, «Стоп» возвращает их же — не 🔵.
    await items.addToInventory(database, slime.id, { typeKey: 'stone', quantity: 1, quality: 1 });
    await items.addToInventory(database, slime.id, { typeKey: 'stone', quantity: 3, quality: 2 });
    await items.addToInventory(database, slime.id, { typeKey: 'wood', quantity: 2, quality: 1 });
    const stacks = async () => (await items.listInventory(database, slime.id))
      .filter((i) => ['stone', 'wood'].includes(i.type_key)).map((i) => `${i.type_key}:${i.quality}:${i.quantity}`).sort();
    const before = await stacks();
    await activity.startCraft(slime.id, 'stone_axe');
    expect(await stacks()).toEqual(['stone:2:2']);
    await activity.stop(slime.id);
    expect(await stacks()).toEqual(before);

    // Мастер с огромной практикой — всё равно не выше 🔵.
    const { RECIPES } = require('../../src/constants/recipes');
    await items.saveSkill(database, slime.id, RECIPES.stone_axe.skill, { practice: 5000, manual_successes: 0, mastered_at: null }, clock.now());
    await activity.startCraft(slime.id, 'stone_axe');
    clock.advance(HOUR);
    await scheduler.runOnce();
    const axe = (await items.listInventory(database, slime.id)).find((i) => i.type_key === 'stone_axe');
    expect(axe.quality).toBe(3);
  });

  test('отравление (GDD §3.5.2): ⚪ ягоды (rng 0) — диарея: без бонуса, слот занят, +20 усталости, «Здоровье» растёт; рыба — рвота; 🔵 — без риска', async () => {
    const slime = await slimeAt(meadow);
    await database.query('UPDATE slimes SET fatigue = 10, hp = 40, hp_at = $2, food_slots = $3 WHERE id = $1', [slime.id, clock.now(), '[]']);
    await items.addToInventory(database, slime.id, { typeKey: 'berries', quantity: 2, quality: 1 });
    await items.addToInventory(database, slime.id, { typeKey: 'fried_fish', quantity: 1, quality: 1 });
    await items.addToInventory(database, slime.id, { typeKey: 'flatbread', quantity: 1, quality: 3 });
    const stack = async (k, q) => (await items.listInventory(database, slime.id)).find((i) => i.type_key === k && i.quality === q);

    const res = await activity.eat(slime.id, (await stack('berries', 1)).id);
    expect(res).toEqual({ food: 'berries', poison: 'diarrhea' });
    let s = await players.getSlime(database, slime.id);
    expect(s.food_slots).toEqual([expect.objectContaining({ food: 'berries', poison: 'diarrhea' })]);
    expect(Number(s.fatigue)).toBe(30);
    expect((await items.getSkill(database, slime.id, 'health')).practice).toBeGreaterThan(0);
    const { rows: [j] } = await database.query("SELECT params FROM journal_entries WHERE slime_id = $1 AND type = 'food.poisoned'", [slime.id]);
    expect(j.params).toEqual({ food: 'berries', poison: 'diarrhea' });

    await activity.eat(slime.id, (await stack('fried_fish', 1)).id);
    s = await players.getSlime(database, slime.id);
    expect(Number(s.hp)).toBeCloseTo(25, 0); // −15
    expect(s.food_slots.filter((x) => x.poison)).toHaveLength(2);

    // 🔵 лепёшка — без риска даже при rng 0: обычный бонус.
    expect(await activity.eat(slime.id, (await stack('flatbread', 3)).id)).toEqual({ food: 'flatbread' });

    // Сводка: строка отравлений и шутка про диарею.
    const digestSim = require('../../src/sim/digest');
    const { translate } = require('../../src/locales');
    const { rows: entries } = await database.query('SELECT * FROM journal_entries WHERE slime_id = $1', [slime.id]);
    const out = digestSim.buildDigest({
      t: (k, p) => translate('ru', k, p), variants: (k) => translate('ru', `journal.${k}`),
      entries, slimes: [s], skillsNow: [], skillsBefore: [], since: new Date(0), now: clock.now(), offsetMin: 180, random: () => 0
    });
    // По видам (GDD §3.5.2): «🤢 отравления: 🚽 Диарея, 🤮 Рвота»; в заголовке — характер слайма.
    const { POISON_BY_KEY } = require('../../src/constants/needs');
    expect(out.text).toContain(`🤢 отравления: ${POISON_BY_KEY.diarrhea.icon} Диарея, ${POISON_BY_KEY.vomit.icon} Рвота`);
    expect(out.text).toContain(`<b>${s.name}</b> · ${translate('ru', `temperament.${s.temperament}`)}`);
    expect(out.text).toMatch(/куст|вернул|вернулся|выйти обратно|громко/); // одна шутка на вид события — про диарею или рвоту
  });

  test('во сне здоровье и выносливость восстанавливаются вдвое быстрее (GDD §3.5.1)', async () => {
    const { minutesToMs } = require('../../src/sim/time');
    const { HEALTH } = require('../../src/constants/monsters');
    const slime = await slimeAt(meadow);
    await database.query('UPDATE slimes SET hp = 10, hp_at = $2, stamina = 0, stamina_at = $2, fatigue = 40, food_slots = $3 WHERE id = $1',
      [slime.id, clock.now(), '[]']);
    clock.advance(minutesToMs(10)); // 10 минут бодрствования — обычная скорость
    await activity.startSleep(slime.id);
    const asleep = await players.getSlime(database, slime.id);
    expect(Number(asleep.hp)).toBeCloseTo(10 + 10 * HEALTH.regenPerMinute);
    // 20 минут сна и «Стоп» — восстановление удвоено.
    clock.advance(minutesToMs(20));
    await activity.stop(slime.id);
    const woke = await players.getSlime(database, slime.id);
    expect(Number(woke.hp)).toBeCloseTo(10 + 10 * HEALTH.regenPerMinute + 20 * HEALTH.regenPerMinute * HEALTH.sleepRegenMultiplier);
    expect(Number(woke.fatigue)).toBeLessThan(40);

    // Полный сон до конца — здоровье тоже удвоено (раньше росло как наяву).
    await database.query('UPDATE slimes SET hp = 10, hp_at = $2, fatigue = 10 WHERE id = $1', [slime.id, clock.now()]); // короткий сон — не упереться в максимум
    await activity.startSleep(slime.id);
    const { minutes } = (await players.getSlime(database, slime.id)).activity;
    clock.advance(minutesToMs(minutes) + 1);
    await scheduler.runOnce();
    const rested = await players.getSlime(database, slime.id);
    expect(rested.activity).toBeNull();
    expect(10 + minutes * HEALTH.regenPerMinute * HEALTH.sleepRegenMultiplier).toBeLessThan(50);
    expect(Number(rested.hp)).toBeCloseTo(10 + minutes * HEALTH.regenPerMinute * HEALTH.sleepRegenMultiplier, 0);
  });

  test('охота на лугу стартовой зоны: бой по раундам до победы, добыча и практика', async () => {
    const slime = await slimeAt(meadow);
    const started = await hunt(combat, slime.id);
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

  test('баг-репорт 2026-12-15: кончилась выносливость — натиск заменён блоком, экран боя это говорит и показывает ⚡', async () => {
    const { renderFight } = require('../../src/handlers/fight-view');
    const { translate } = require('../../src/locales');
    const slime = await slimeAt(meadow);
    const started = await hunt(combat, slime.id);
    expect(started.stamina).toBeGreaterThan(0);
    expect(started.staminaMax).toBeGreaterThan(0);
    await database.query('UPDATE slimes SET stamina = 1, stamina_at = $2, hp = 50, hp_at = $2 WHERE id = $1', [slime.id, clock.now()]);
    const res = await combat.act(slime.id, 'melee');
    expect(res.round.slimeAction).toBe('block');
    expect(res.round.wanted).toBe('melee');
    if (res.outcome === 'continue') {
      expect(res.stamina).toBe(1 + COMBAT.tiredBlockRestore); // блок без сил вернул ⚡
      const s = await players.getSlime(database, slime.id);
      expect(s.activity.last.wanted).toBe('melee'); // сайт берёт прошлый раунд из занятия
      const t = (k, p) => translate('ru', k, p);
      const { text } = renderFight(t, { ...res, monster: s.activity.monster, name: s.name });
      expect(text).toContain(t('fight.no_stamina', { action: t('fight.act_melee') }));
      expect(text).toContain('⚡ 6/');
      const next = await combat.act(slime.id, 'melee'); // следующим ходом снова бьёт
      expect(next.round.slimeAction).toBe('melee');
    }
  });

  test('освоил боевой навык в ручном бою — отдельное сообщение-поздравление (строку в экране боя стирает следующий раунд)', async () => {
    const slime = await slimeAt(meadow);
    await hunt(combat, slime.id);
    const s = await players.getSlime(database, slime.id);
    const habit = require('../../src/constants/monsters').MONSTERS[s.activity.monster].habit;
    const counter = Object.keys(COMBAT.beats).find((a) => COMBAT.beats[a] === habit);
    await database.query(`INSERT INTO slime_skills (slime_id, skill, practice, manual_successes) VALUES ($1, $2, 3, 4)
      ON CONFLICT (slime_id, skill) DO UPDATE SET manual_successes = 4, mastered_at = NULL`, [slime.id, counter]);
    await database.query('DELETE FROM outbox');
    await combat.act(slime.id, counter);
    const { rows } = await database.query("SELECT payload FROM outbox WHERE payload->>'key' = 'skill.mastered'");
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({ slimeId: slime.id, keys: { skill: `skill.${counter}` } });
  });

  async function winHunt(slime) {
    await hunt(combat, slime.id);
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

  test('дичь — запас: победа забирает единицу, выбили — босс побеждённого вида и охоты нет; мало дичи — зверя не найти', async () => {
    const reserves = require('../../src/repositories/reserves');
    const cell = await world.getCellInfo(database, meadow.q, meadow.r);
    const slime = await slimeAt(meadow);
    // Последний зверь (запас 1 из 1 — ещё «много»): победа выбивает дичь.
    await reserves.lockReserve(database, cell.territory_id, 'game');
    await database.query("UPDATE territory_reserves SET amount = 1, max = 1 WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
    expect((await winHunt(slime)).outcome).toBe('win');
    const bosses = await reserves.listAliveBosses(database, cell.territory_id);
    expect(bosses.find((b) => b.resource === 'game')).toMatchObject({ boss_key: 'beetle_queen_young' }); // били жука
    expect((await database.query('SELECT 1 FROM territory_kills WHERE territory_id = $1', [cell.territory_id])).rows).toEqual([]); // счёт заново
    // Дичи нет, но вожак жив — охота может наткнуться на него (rng = 0).
    const met = await hunt(combat, slime.id);
    expect(met).toMatchObject({ bossMet: true, activity: { monster: 'beetle_queen_young' } });
    const ev = (await players.getSlime(database, slime.id)).activity_event_id;
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [slime.id]);
    await database.query('DELETE FROM scheduled_events WHERE id = $1', [ev]);
    // АФК без опыта рейдов обходит вожака, а зверя нет: отказ «выбита», «Скрытность» засчитана.
    expect(await hunt(combat, slime.id, { afk: true })).toEqual({ noGame: 'depleted', sneaked: 'beetle_queen_young' });
    const keys = (await database.query("SELECT payload->>'key' AS k FROM outbox")).rows.map((r) => r.k);
    expect(keys).toContain('hunt.depleted');

    // Мало дичи (1 из 100, rng = 0) — зверя не нашли.
    await database.query("UPDATE raid_bosses SET defeated_at = now() WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
    await database.query("UPDATE territory_reserves SET amount = 1, max = 100 WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
    expect(await hunt(combat, slime.id)).toEqual({ noGame: 'no_game_found' });
    await database.query("DELETE FROM territory_reserves WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
  });

  test('вещь с босса: одному участнику по доле урона, 🔵; сумка полна — на склад рода; шанс не выпал — без вещи', async () => {
    const reserves = require('../../src/repositories/reserves');
    const { defeatBoss } = require('../../src/services/worldService');
    const cell = await world.getCellInfo(database, meadow.q, meadow.r);
    const strong = await slimeAt(meadow);
    const weak = await slimeAt(meadow);
    await reserves.lockReserve(database, cell.territory_id, 'game');
    const fell = async (bossKey, dice) => {
      const boss = await reserves.spawnBoss(database, { territoryId: cell.territory_id, resource: 'game', bossKey, hp: 100, at: clock.now() });
      await database.query('INSERT INTO raid_damage (boss_id, slime_id, damage) VALUES ($1, $2, 90), ($1, $3, 10)', [boss.id, strong.id, weak.id]);
      await database.query('DELETE FROM outbox');
      // Броски сундука (шанс, кому) — заданы; качество награды — ⚪.
      const { rollTrophy } = require('../../src/sim/world');
      const rolled = rollTrophy({ next: () => dice.shift() }, bossKey, [{ slime_id: strong.id, damage: 90 }, { slime_id: weak.id, damage: 10 }]);
      const spy = jest.spyOn(require('../../src/sim/world'), 'rollTrophy').mockReturnValue(rolled);
      await database.transaction((db) => defeatBoss(db, boss, clock.now(), { next: () => 0 }));
      spy.mockRestore();
      return (await database.query("SELECT payload FROM outbox WHERE payload->>'key' LIKE 'raid.trophy%'")).rows.map((r) => r.payload);
    };
    const claws = async () => (await database.query("SELECT * FROM items WHERE type_key = 'pack_claws' ORDER BY id")).rows;

    expect(await fell('pack_leader', [0.5])).toEqual([]);          // 50 % — не выпало
    expect(await fell('pack_leader_young', [0.1])).toEqual([]);    // стартовая зона — 10 %
    expect(await claws()).toEqual([]);

    const [msg] = await fell('pack_leader', [0.49, 0.95]);         // 95 % урона — доля слабого
    expect(msg).toMatchObject({ key: 'raid.trophy', slimeId: weak.id, keys: { boss: 'monster.pack_leader', item: 'item.pack_claws' } });
    const [mine] = await claws();
    expect(mine).toMatchObject({ container_type: 'slime', container_id: String(weak.id), quality: 3, equipped_slot: null, maker_name: null });
    expect(Number(mine.durability)).toBe(120);

    // Сумка сильного полна, склад рода на территории есть — вещь там.
    const { rows: [s] } = await database.query('SELECT house_id FROM slimes WHERE id = $1', [strong.id]);
    const { rows: [st] } = await database.query(
      `INSERT INTO buildings (house_id, territory_id, q, r, kind, status, durability, completed_at)
       VALUES ($1, $2, $3, $4, 'manor', 'active', 100, now()) RETURNING id`, [s.house_id, cell.territory_id, meadow.q, meadow.r]);
    await items.addToInventory(database, strong.id, { typeKey: 'stone', quantity: 200 });
    expect((await fell('pack_leader', [0, 0]))[0]).toMatchObject({ key: 'raid.trophy_stored', slimeId: strong.id });
    expect((await claws())[1]).toMatchObject({ container_type: 'storage', container_id: String(st.id) });
    const { rows: log } = await database.query("SELECT params FROM journal_entries WHERE type = 'raid.trophy' ORDER BY id");
    expect(log.map((r) => r.params)).toEqual([
      { monster: 'pack_leader', item: 'pack_claws', stored: false }, { monster: 'pack_leader', item: 'pack_claws', stored: true }]);
    // Награда краба-великана — камень, не мясо.
    await fell('giant_crab', [0.9]);
    const { rows: [win] } = await database.query("SELECT params FROM journal_entries WHERE type = 'raid.win' ORDER BY id DESC LIMIT 1");
    expect(win.params).toMatchObject({ monster: 'giant_crab', resource: 'game', item: 'stone' });
    await database.query('DELETE FROM buildings WHERE id = $1', [st.id]);
    await database.query("DELETE FROM territory_reserves WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
  });

  test('охота при живом боссе: шанс наткнуться на него; прокрался — растёт «Скрытность»; в АФК без опыта рейдов — обходит', async () => {
    const reserves = require('../../src/repositories/reserves');
    const cell = await world.getCellInfo(database, meadow.q, meadow.r);
    const boss = await reserves.spawnBoss(database, { territoryId: cell.territory_id, resource: 'herbs', bossKey: 'thorn_giant_young', hp: 100, at: clock.now() });
    // rng = 0 — «наткнулся»: бой с боссом.
    const a = await slimeAt(meadow);
    const met = await hunt(combat, a.id);
    expect(met.bossMet).toBe(true);
    expect(met.activity).toMatchObject({ monster: 'thorn_giant_young', raid_boss_id: Number(boss.id) });
    // rng = 0.99 — прокрался мимо: обычная охота, «Скрытность» растёт.
    const lucky = createCombatService({ database, clock, rng: { next: () => 0.99 } });
    const b = await slimeAt(meadow);
    const sneak = await hunt(lucky, b.id);
    expect(sneak.sneaked).toBe('thorn_giant_young');
    expect(sneak.activity.raid_boss_id).toBeUndefined();
    expect((await items.getSkill(database, b.id, 'stealth')).practice).toBeGreaterThan(0);
    // АФК без опыта рейдов — даже при «наткнулся» обходит босса.
    const c = await slimeAt(meadow);
    const afkHunt = await hunt(combat, c.id, { afk: true, tactic: 'block' });
    expect(afkHunt.bossMet).toBeUndefined();
    expect(afkHunt.sneaked).toBe('thorn_giant_young');
    await database.query('UPDATE raid_bosses SET defeated_at = now() WHERE id = $1', [boss.id]);
  });

  test('дичь выбита, жив вожак стаи: охота может наткнуться на него; прокрался — «Скрытность» растёт, хоть зверя и нет', async () => {
    const reserves = require('../../src/repositories/reserves');
    const { GAME } = require('../../src/constants/world');
    const cell = await world.getCellInfo(database, meadow.q, meadow.r);
    await database.transaction((db) => reserves.lockReserve(db, cell.territory_id, GAME.resource));
    await database.query('UPDATE territory_reserves SET amount = 0 WHERE territory_id = $1 AND resource = $2', [cell.territory_id, GAME.resource]);
    const boss = await reserves.spawnBoss(database, { territoryId: cell.territory_id, resource: GAME.resource, bossKey: 'pack_leader', hp: 500, at: clock.now() });
    // rng = 0 — наткнулся на вожака, хотя дичи нет.
    const a = await slimeAt(meadow);
    const met = await hunt(combat, a.id);
    expect(met).toMatchObject({ bossMet: true, activity: { monster: 'pack_leader', raid_boss_id: Number(boss.id) } });
    // rng = 0.99 — прокрался: зверя нет, но практика «Скрытности» сохранена (без отката).
    const lucky = createCombatService({ database, clock, rng: { next: () => 0.99 } });
    const b = await slimeAt(meadow);
    const res = await hunt(lucky, b.id);
    expect(res).toEqual({ noGame: 'depleted', sneaked: 'pack_leader' });
    expect((await items.getSkill(database, b.id, 'stealth')).practice).toBeGreaterThan(0);
    expect((await players.getSlime(database, b.id)).activity).toBeNull();
    await database.query('UPDATE raid_bosses SET defeated_at = now() WHERE id = $1', [boss.id]);
    await database.query('DELETE FROM territory_reserves WHERE territory_id = $1 AND resource = $2', [cell.territory_id, GAME.resource]);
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

  test('охота: дичь есть — бой сразу и одно сообщение; нет — поиск 3 мин (дефицит ×1.6), «Стоп» прерывает, в конце одно «не нашёл» с «Искать снова»', async () => {
    const reserves = require('../../src/repositories/reserves');
    const worldSim = require('../../src/sim/world');
    const { minutesToMs } = require('../../src/sim/time');
    const { HUNT_SEARCH } = require('../../src/constants/monsters');
    const cell = await world.getCellInfo(database, meadow.q, meadow.r);
    await reserves.lockReserve(database, cell.territory_id, 'game');
    await database.query("UPDATE territory_reserves SET amount = max WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
    const base = HUNT_SEARCH.minutes * worldSim.effectsAt(clock.now()).gatherMultiplier;

    const slime = await slimeAt(meadow);
    // Нашёл сразу: бой без ожидания и одно сообщение «к бою!» с кнопками ходов; усталость — как у работы.
    await database.query('DELETE FROM outbox');
    const first = await combat.startHunt(slime.id);
    expect(first.found).toBe(true);
    const fighting = await players.getSlime(database, slime.id);
    expect(fighting.activity).toMatchObject({ type: 'fight', round: 1 });
    expect(Number(fighting.fatigue)).toBeGreaterThan(0);
    const found = (await database.query('SELECT kind, payload FROM outbox')).rows;
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'fight', payload: { key: 'hunt.found', fight: { outcome: 'start' } } });

    // Мало дичи (1 из 100, rng = 0): поиск дольше ×1.6 и без зверя — одно сообщение с кнопкой.
    await database.query("UPDATE territory_reserves SET amount = 1, max = 100 WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
    const b = await slimeAt(meadow);
    await database.query('DELETE FROM outbox');
    const scarce = await combat.startHunt(b.id);
    expect(scarce.found).toBe(false);
    expect(scarce.minutes).toBeCloseTo(base * 1.6);
    expect(await activity.stop(b.id)).toBe(true); // «Стоп» прерывает поиск
    expect((await players.getSlime(database, b.id)).activity).toBeNull();
    await database.query('DELETE FROM outbox');
    await combat.startHunt(b.id);
    expect((await players.getSlime(database, b.id)).activity).toMatchObject({ type: 'hunt_search', miss: 'no_game_found' });
    clock.advance(minutesToMs(scarce.minutes) + 1);
    await scheduler.runOnce();
    expect((await players.getSlime(database, b.id)).activity).toBeNull();
    // Только сообщения этого слайма: у незаконченных боёв прошлых тестов свои таймеры ходов.
    const miss = (await database.query("SELECT payload FROM outbox WHERE payload->>'slimeId' = $1", [String(b.id)])).rows;
    expect(miss).toHaveLength(1);
    expect(miss[0].payload).toMatchObject({
      key: 'hunt.miss', keys: { reason: 'hunt.reason_no_game_found' }, buttons: [{ key: 'hunt.btn_again', data: `a:hunt@${b.id}` }]
    });
    const { rows: j } = await database.query("SELECT params FROM journal_entries WHERE slime_id = $1 AND type = 'hunt.miss'", [b.id]);
    expect(j).toHaveLength(2); // два поиска (первый прерван «Стопом»)
    const { translate } = require('../../src/locales');
    expect(translate('ru', 'hunt.miss', { name: 'T', reason: translate('ru', 'hunt.reason_no_game_found') })).toContain('искал зверя — не нашёл: дичи здесь мало');
    await database.query("DELETE FROM territory_reserves WHERE territory_id = $1 AND resource = 'game'", [cell.territory_id]);
    await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1', [slime.id]);
  });

  test('таймаут хода: worker сам защищается и присылает сообщение боя', async () => {
    const slime = await slimeAt(meadow);
    await hunt(combat, slime.id);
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

  test('гибель: штраф ресурсов, состояние dead, воскрешение в случайной клетке стартовой зоны', async () => {
    const slime = await slimeAt(meadow);
    await items.addToInventory(database, slime.id, { typeKey: 'berries', quantity: 10 });
    await hunt(combat, slime.id);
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
    // После гибели охотиться нельзя — вместо «Охотиться ещё» кнопка «Открыть экран» (срок воскрешения).
    expect(view.keyboard.inline_keyboard.flat().map((b) => b.callback_data)).toEqual(['s:open']);
    expect(view.keyboard.inline_keyboard[0][0].text).toBe('🟢 Открыть экран');

    const dead = await players.getSlime(database, slime.id);
    expect(dead.state).toBe('dead');
    expect((await items.countByType(database, slime.id)).berries).toBe(8);
    await expect(activity.startGather(slime.id, 'berries')).rejects.toMatchObject({ code: 'dead' });

    // Воскрешение — в клетке, которую выбрал getRandomSpawnCell (случайная клетка зоны, GDD §3.6).
    const far = (await database.query(`SELECT c.q, c.r FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE t.is_starter_zone ORDER BY abs(c.q) + abs(c.r) + abs(c.q + c.r) DESC, c.q, c.r LIMIT 1`)).rows[0];
    const stub = world.getRandomSpawnCell;
    world.getRandomSpawnCell = async () => far;
    try {
      clock.advance(HOUR);
      await scheduler.runOnce();
    } finally {
      world.getRandomSpawnCell = stub;
    }
    const alive = await players.getSlime(database, slime.id);
    expect(alive.state).toBe('alive');
    expect({ q: alive.q, r: alive.r }).toEqual(far);
    expect(Number(alive.hp)).toBeGreaterThan(0);
  });

  test('воскрешение в клетке убежища (GDD §3.3, 2026-12-14): шалаш рода — там; аренда истекла — стартовая зона', async () => {
    const land = require('../../src/repositories/land');
    const slime = await slimeAt(meadow);
    // Шалаш рода — вне стартовой зоны, на клетке grove.
    const cell = (await database.query('SELECT territory_id FROM cells WHERE q = $1 AND r = $2', [grove.q, grove.r])).rows[0];
    const hut = await land.createBuilding(database, { territoryId: cell.territory_id, q: grove.q, r: grove.r, kind: 'hut', houseId: slime.house_id });
    await land.setStatus(database, hut.id, 'active', { completedAt: clock.now() });
    await database.query('INSERT INTO shelters (slime_id, building_id, paid_until) VALUES ($1, $2, NULL)', [slime.id, hut.id]);

    const dieAndRevive = async () => {
      await database.transaction(async (db) => {
        const s = await players.getSlime(db, slime.id, { forUpdate: true });
        await combat.die(db, s, { now: clock.now(), monster: 'slug_beetle' });
      });
      clock.advance(HOUR);
      await scheduler.runOnce();
      const alive = await players.getSlime(database, slime.id);
      expect(alive.state).toBe('alive');
      const { rows } = await database.query(
        "SELECT payload FROM outbox WHERE payload->>'slimeId' = $1 AND payload->>'key' LIKE 'fight.revived%' ORDER BY id DESC LIMIT 1", [String(slime.id)]
      );
      return { cell: { q: alive.q, r: alive.r }, payload: rows[0].payload };
    };

    const atHut = await dieAndRevive();
    expect(atHut.cell).toEqual({ q: grove.q, r: grove.r });
    expect(atHut.payload.key).toBe('fight.revived_shelter');
    const { renderMessage } = require('../../src/worker/sender');
    const coords = require('../../src/sim/coords');
    const { x, y } = coords.params(grove);
    expect(renderMessage(atHut.payload, 'ru')).toContain(`снова жив — в своём убежище (Шалаш), клетка (${x}, ${y})`);

    // Убежище — оплаченная комната, срок вышел: убежища нет, воскрешение в стартовой зоне (как раньше).
    await database.query('UPDATE shelters SET paid_until = $2 WHERE slime_id = $1', [slime.id, new Date(clock.now().getTime() - 1000)]);
    const atStart = await dieAndRevive();
    const spawn = await world.getRandomSpawnCell(database);
    expect(atStart.cell).toEqual({ q: spawn.q, r: spawn.r });
    expect(atStart.payload.key).toBe('fight.revived');
  });

  test('на клетке без монстров охотиться нельзя', async () => {
    const slime = await slimeAt(grove);
    await expect(combat.startHunt(slime.id)).rejects.toMatchObject({ code: 'no_monsters' });
  });
});
