// Интеграция подслоя 2a: добыча, навыки и освоение, готовка, еда, усталость и сон.
// Нужна DATABASE_URL_TEST (все таблицы в ней очищаются!). Без неё — пропуск.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService, ActivityError } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createScheduler } = require('../../src/worker/scheduler');
const { ensurePlayer } = require('../../src/services/playerService');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { MASTERY_SUCCESSES } = require('../../src/constants/skills');

const { BACKGROUND_NOOP } = require('../utils/background-events');

const { NEUTRAL_TIME } = require('../utils/world-time');
const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const HOUR = 60 * 60 * 1000;

// Бросок «всегда удача»: rng.next() = 0.
const luckyRng = () => ({ next: () => 0 });

describeDb('подслой 2a: жизнь слайма (PostgreSQL)', () => {
  let clock;
  let activity;
  let movement;
  let scheduler;
  let meadowCell;
  let groveCell;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    const { rows: m } = await database.query("SELECT q, r FROM cells WHERE terrain = 'meadow' ORDER BY abs(q) + abs(r) LIMIT 1");
    const { rows: g } = await database.query("SELECT q, r FROM cells WHERE terrain = 'grove' ORDER BY abs(q) + abs(r) LIMIT 1");
    meadowCell = m[0];
    groveCell = g[0];
  });

  afterAll(async () => {
    await database.close();
  });

  beforeEach(() => {
    clock = createFakeClock(NEUTRAL_TIME); // без сезона и погоды (слой 6)
    activity = createActivityService({ database, clock, rngFor: luckyRng });
    movement = createMovementService({ database, clock });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: {
        ...BACKGROUND_NOOP, // сводки, вдохновение, сезоны — в своих тестах
        [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, [movement.STEP_EVENT]: movement.handleStepEvent
      }
    });
  });

  let nextUser = 3000;
  async function slimeAt(cell) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, cell.q, cell.r]);
    return players.getSlime(database, slime.id);
  }

  async function finishActivity() {
    clock.advance(10 * HOUR);
    await scheduler.runOnce();
  }

  test('добыча ягод: ресурс в инвентаре, практика растёт, приходит сообщение с «Ещё раз»', async () => {
    const slime = await slimeAt(meadowCell);
    await activity.startGather(slime.id, 'berries');
    expect((await players.getSlime(database, slime.id)).activity.type).toBe('gather');
    await finishActivity();

    const counts = await items.countByType(database, slime.id);
    expect(counts.berries).toBeGreaterThanOrEqual(1);
    const skill = await items.getSkill(database, slime.id, 'foraging');
    expect(skill.practice).toBeGreaterThan(0);
    expect(skill.manual_successes).toBe(1);
    const after = await players.getSlime(database, slime.id);
    expect(after.activity).toBeNull();
    expect(Number(after.fatigue)).toBeGreaterThan(0);
    const { rows } = await database.query(
      "SELECT payload FROM outbox WHERE payload->>'key' = 'gather.success' ORDER BY id DESC LIMIT 1"
    );
    expect(rows[0].payload.buttons[0].data).toBe(`a:ga:berries@${slime.id}`); // кнопка помнит слайма (GDD §8.6)
    // Шутка — своя у ресурса (те же, что в сводке), подставлена в текст.
    expect(rows[0].payload.joke).toMatchObject({ key: 'journal.gather_success_berries' });
    const { renderMessage } = require('../../src/worker/sender');
    const { translate } = require('../../src/locales');
    for (const lang of ['ru', 'en']) {
      const text = renderMessage(rows[0].payload, lang);
      const pool = translate(lang, 'journal.gather_success_berries');
      const line = pool[rows[0].payload.joke.i % pool.length].replace(/\{\{(\w+)\}\}/g, (w, n) => ({ name: rows[0].payload.params.name, quantity: rows[0].payload.params.quantity, item: translate(lang, 'item.berries') }[n]));
      expect(text).toContain(`<i>${line}</i>`);
      expect(text).not.toContain('{{');
    }
    // Старое сообщение без шутки — без «{{joke}}» в тексте.
    expect(renderMessage({ key: 'gather.fail', params: { name: 'X' }, keys: { resource: 'item.clay' } }, 'ru')).not.toContain('{{');
  });

  test(`освоение после ${MASTERY_SUCCESSES} удачных сборов — отдельное сообщение`, async () => {
    const slime = await slimeAt(meadowCell);
    for (let i = 0; i < MASTERY_SUCCESSES; i++) {
      await activity.startGather(slime.id, 'herbs');
      await finishActivity();
    }
    const skill = await items.getSkill(database, slime.id, 'foraging');
    expect(skill.mastered_at).not.toBeNull();
    const { rows } = await database.query(
      `SELECT count(*)::int AS n FROM outbox o JOIN houses h ON h.user_id = o.chat_id
        WHERE h.id = $1 AND o.payload->>'key' = 'skill.mastered'`, [slime.house_id]
    );
    expect(rows[0].n).toBe(1);
  });

  test('ресурс не с этого ландшафта — отказ; занятой слайм не начинает второе дело', async () => {
    const slime = await slimeAt(meadowCell);
    await expect(activity.startGather(slime.id, 'wood')).rejects.toMatchObject({ code: 'not_here' });
    await activity.startGather(slime.id, 'berries');
    await expect(activity.startGather(slime.id, 'herbs')).rejects.toMatchObject({ code: 'busy' });
  });

  test('готовка забирает материалы и даёт блюдо (стопка без подписи мастера, GDD §3.13.3); отмена возвращает материалы', async () => {
    const slime = await slimeAt(groveCell);
    await items.addToInventory(database, slime.id, { typeKey: 'mushrooms', quantity: 4 });

    await activity.startCraft(slime.id, 'baked_mushrooms');
    expect((await items.countByType(database, slime.id)).mushrooms).toBe(2);
    await activity.stop(slime.id);
    expect((await items.countByType(database, slime.id)).mushrooms).toBe(4);

    await activity.startCraft(slime.id, 'baked_mushrooms');
    await finishActivity();
    const inv = await items.listInventory(database, slime.id);
    const dish = inv.find((i) => i.type_key === 'baked_mushrooms');
    expect(dish).toMatchObject({ maker_name: null, maker_slime_id: null, rarity: 1 }); // еда разных поваров складывается
    expect(dish.quality).toBeGreaterThanOrEqual(1);
    await expect(activity.startCraft(slime.id, 'fried_fish')).rejects.toMatchObject({ code: 'no_inputs' });
  });

  test('после готовки — «Готовить ещё», пока хватает материалов; ремесло — «Мастерить ещё»', async () => {
    const slime = await slimeAt(groveCell);
    await items.addToInventory(database, slime.id, { typeKey: 'mushrooms', quantity: 4 });
    const last = async (key) => (await database.query(
      "SELECT payload FROM outbox WHERE chat_id = $1 AND payload->>'key' = $2 ORDER BY id DESC LIMIT 1",
      [(await database.query('SELECT user_id FROM houses WHERE id = $1', [slime.house_id])).rows[0].user_id, key]
    )).rows[0].payload;
    await activity.startCraft(slime.id, 'baked_mushrooms');
    await finishActivity();
    const first = await last('craft.done');
    expect(first.buttons).toEqual([expect.objectContaining({ key: 'craft.btn_again_cook', data: `a:c:baked_mushrooms@${slime.id}` })]);
    await activity.startCraft(slime.id, 'baked_mushrooms'); // кнопка ведёт туда же — вторая порция
    await finishActivity();
    expect((await last('craft.done')).buttons || []).toEqual([]); // грибы кончились — кнопки нет

    await items.addToInventory(database, slime.id, { typeKey: 'reed', quantity: 8 });
    await activity.startCraft(slime.id, 'reed_hat');
    await finishActivity();
    expect((await last('craft.made')).buttons[0]).toMatchObject({ key: 'craft.btn_again_make', data: `a:c:reed_hat@${slime.id}` });
  });

  test('/admin_item: в сумке ровно n предмета, повтор — то же; другие предметы не трогает', async () => {
    const { setBagItem } = require('../../src/services/adminItemService');
    const slime = await slimeAt(meadowCell);
    await items.addToInventory(database, slime.id, { typeKey: 'berries', quantity: 2 });
    const tx = (fn) => database.transaction(fn);
    expect(await tx((db) => setBagItem(db, slime.id, 'wild_grain', 6))).toBe(6);
    expect(await tx((db) => setBagItem(db, slime.id, 'wild_grain', 6))).toBe(6);
    expect((await items.countByType(database, slime.id)).wild_grain).toBe(6);
    await tx((db) => setBagItem(db, slime.id, 'wild_grain', 1));
    const counts = await items.countByType(database, slime.id);
    expect(counts.wild_grain).toBe(1);
    expect(counts.berries).toBe(2);
  });

  test('еда занимает слот и поднимает максимумы; ту же еду второй раз — нельзя', async () => {
    const slime = await slimeAt(meadowCell);
    await items.addToInventory(database, slime.id, { typeKey: 'berries', quantity: 2 });
    const [berries] = await items.listInventory(database, slime.id);
    await activity.eat(slime.id, berries.id);
    const fed = await players.getSlime(database, slime.id);
    expect(fed.food_slots).toHaveLength(1);
    expect((await items.countByType(database, slime.id)).berries).toBe(1);
    const [rest] = await items.listInventory(database, slime.id);
    await expect(activity.eat(slime.id, rest.id)).rejects.toMatchObject({ code: 'same_food' });
  });

  test('живительный сок восполняет всё ❤️, примитивное пиво — всю ⚡, до нового максимума (GDD §3.5.2)', async () => {
    const slime = await slimeAt(meadowCell);
    await database.query("UPDATE slimes SET hp = 5, hp_at = $2, stamina = 5, stamina_at = $2, food_slots = '[]' WHERE id = $1", [slime.id, clock.now()]);
    const drink = async (typeKey) => {
      await items.addToInventory(database, slime.id, { typeKey, quantity: 1, quality: 3 });
      return activity.eat(slime.id, (await items.listInventory(database, slime.id)).find((i) => i.type_key === typeKey).id);
    };
    expect(await drink('vital_juice')).toEqual({ food: 'vital_juice', restored: 'hp' });
    let s = await players.getSlime(database, slime.id);
    expect([Number(s.hp), Number(s.stamina)]).toEqual([120, 5]); // 50 + 70; выносливость не тронута
    expect(await drink('primitive_beer')).toEqual({ food: 'primitive_beer', restored: 'stamina' });
    s = await players.getSlime(database, slime.id);
    expect([Number(s.hp), Number(s.stamina)]).toEqual([120, 120]);
  });

  test('травяной чай меняет характер на другой, держит слот 2 часа и виден в «Последних делах»; отравился — характер прежний (GDD §3.5.7)', async () => {
    const slime = await slimeAt(meadowCell);
    await database.query("UPDATE slimes SET temperament = 'sleepy', food_slots = '[]' WHERE id = $1", [slime.id]);
    const drink = async (service, quality) => {
      await items.addToInventory(database, slime.id, { typeKey: 'herbal_tea', quantity: 1, quality });
      return service.eat(slime.id, (await items.listInventory(database, slime.id)).find((i) => i.type_key === 'herbal_tea').id);
    };
    const res = await drink(activity, 3);
    const s = await players.getSlime(database, slime.id);
    expect(res).toEqual({ food: 'herbal_tea', temperament: s.temperament });
    expect(s.temperament).not.toBe('sleepy');
    expect(s.food_slots.map((x) => x.food)).toEqual(['herbal_tea']);
    await expect(drink(activity, 3)).rejects.toMatchObject({ code: 'same_food' });
    const { rows: [j] } = await database.query("SELECT params FROM journal_entries WHERE slime_id = $1 AND type = 'temperament.changed'", [slime.id]);
    expect(j.params).toEqual({ from: 'sleepy', to: s.temperament });
    // ⚪ чай и бросок 0 — отравление.
    await database.query("UPDATE slimes SET food_slots = '[]' WHERE id = $1", [slime.id]);
    const unlucky = createActivityService({ database, clock, rngFor: () => ({ next: () => 0, int: () => 0 }) });
    await database.query("DELETE FROM items WHERE container_type = 'slime' AND container_id = $1", [slime.id]);
    expect((await drink(unlucky, 1)).poison).toBeTruthy();
    expect((await players.getSlime(database, slime.id)).temperament).toBe(s.temperament);
  });

  test('еда поднимает только максимум ❤️ — текущее не прыгает, сколько бы слайм ни был здоров (баг 2026-12-16)', async () => {
    for (const idleMin of [0, 10, 600]) {
      const slime = await slimeAt(meadowCell);
      const hpAt = new Date(clock.now().getTime() - idleMin * 60000);
      await database.query('UPDATE slimes SET hp = 50, hp_at = $2 WHERE id = $1', [slime.id, hpAt]);
      await items.addToInventory(database, slime.id, { typeKey: 'fried_meat', quantity: 1, quality: 3 });
      const [meat] = await items.listInventory(database, slime.id);
      await activity.eat(slime.id, meat.id);
      const fed = await players.getSlime(database, slime.id);
      expect(Number(fed.hp)).toBe(50);
      expect(new Date(fed.hp_at).getTime()).toBe(clock.now().getTime());
    }
  });

  test('во сне есть нельзя (GDD §3.5.1): ошибка «sleeping», еда цела; проснулся — ест', async () => {
    const slime = await slimeAt(meadowCell);
    await items.addToInventory(database, slime.id, { typeKey: 'berries', quantity: 1 });
    const [berries] = await items.listInventory(database, slime.id);
    await players.updateSlimeNeeds(database, slime.id, { fatigue: 100 });
    await activity.startSleep(slime.id);
    await expect(activity.eat(slime.id, berries.id)).rejects.toMatchObject({ code: 'sleeping' });
    expect((await items.countByType(database, slime.id)).berries).toBe(1);
    expect((await players.getSlime(database, slime.id)).food_slots).toHaveLength(0);
    await finishActivity();
    await activity.eat(slime.id, berries.id);
    expect((await players.getSlime(database, slime.id)).food_slots).toHaveLength(1);
    // Под открытым небом — шутка из набора сводки (GDD §8.1.3).
    const { rows: [note] } = await database.query("SELECT payload FROM outbox WHERE payload->>'key' = 'sleep.done' ORDER BY id DESC LIMIT 1");
    expect(note.payload.joke).toMatchObject({ key: 'journal.sleep' });
  });

  test('полная усталость: добывать нельзя, запас последних сил вышел — и идти; сон снимает усталость', async () => {
    const slime = await slimeAt(meadowCell);
    await players.updateSlimeNeeds(database, slime.id, { fatigue: 100 });
    await expect(activity.startGather(slime.id, 'berries')).rejects.toMatchObject({ code: 'exhausted' });
    await players.updateSlimeNeeds(database, slime.id, { fatigue: 106 }); // 6 клеток на последних силах пройдены (GDD §3.5.8)
    await expect(movement.startStep(slime.id, 'e', slime)).rejects.toMatchObject({ code: 'exhausted' });

    await activity.startSleep(slime.id);
    await finishActivity();
    const rested = await players.getSlime(database, slime.id);
    expect(Number(rested.fatigue)).toBe(0);
    await expect(activity.startSleep(slime.id)).rejects.toBeInstanceOf(ActivityError);
  });

  test('ходьба утомляет', async () => {
    const slime = await slimeAt(meadowCell);
    const terrainAt = await world.loadTerrainMap(database);
    const hex = require('../../src/sim/hex');
    const dir = hex.DIRECTION_KEYS.find((d) => {
      const n = hex.neighbor(slime.q, slime.r, d);
      return terrainAt(n.q, n.r) && !['river', 'mountain', 'sea'].includes(terrainAt(n.q, n.r));
    });
    await movement.startStep(slime.id, dir, slime);
    await finishActivity();
    expect(Number((await players.getSlime(database, slime.id)).fatigue)).toBeGreaterThan(0);
  });

  test('хитиновые черевички: выделка из 4 хитина, шаг ×0,9, износ −1 за шаг (GDD §3.13.1)', async () => {
    const equipment = require('../../src/sim/equipment');
    const slime = await slimeAt(meadowCell);
    await items.addToInventory(database, slime.id, { typeKey: 'chitin', quantity: 4 });
    await activity.startCraft(slime.id, 'chitin_shoes');
    await finishActivity();
    const shoes = (await items.listInventory(database, slime.id)).find((i) => i.type_key === 'chitin_shoes');
    expect(shoes).toBeTruthy();
    expect(Number(shoes.durability)).toBe(equipment.fullDurability('chitin_shoes', shoes.quality));
    const pace = equipment.effects('chitin_shoes', shoes.quality).moveSpeed;
    expect((await items.countByType(database, slime.id)).chitin || 0).toBe(0);

    const terrainAt = await world.loadTerrainMap(database);
    const hex = require('../../src/sim/hex');
    const dir = hex.DIRECTION_KEYS.find((d) => {
      const n = hex.neighbor(slime.q, slime.r, d);
      return terrainAt(n.q, n.r) && !['river', 'mountain', 'sea'].includes(terrainAt(n.q, n.r));
    });
    const barefoot = await movement.startStep(slime.id, dir, slime);
    await movement.stop(slime.id);
    expect((await items.stepFactorOf(database, slime.id)).factor).toBe(1);
    await database.transaction((db) => items.equip(db, slime.id, shoes.id, 'shoes'));
    expect((await items.stepFactorOf(database, slime.id)).factor).toBeCloseTo(pace);
    const shod = await movement.startStep(slime.id, dir, slime);
    expect(shod.firstStepAt - clock.now()).toBeCloseTo((barefoot.firstStepAt - clock.now()) * pace, -2);
    await finishActivity();
    const worn = (await items.listEquipped(database, slime.id)).find((i) => i.id === shoes.id);
    expect(worn.durability).toBe(Number(shoes.durability) - 1);
  });

  test('сбор начинается и во время пути: путь прерывается', async () => {
    const slime = await slimeAt(meadowCell);
    const target = await world.getSpawnCell(database);
    if (target.q !== slime.q || target.r !== slime.r) {
      await movement.startMove(slime.id, target);
      await activity.startGather(slime.id, 'berries');
      const s = await players.getSlime(database, slime.id);
      expect(s.activity.type).toBe('gather');
      expect({ q: s.q, r: s.r }).toEqual(meadowCell);
    }
  });
});
