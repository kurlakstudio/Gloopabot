// Интеграция: порядок и фильтр вещей, поломка, «Надеть лучшее» / «Снять всё», сводка по слаймам,
// настоящее время добычи (GDD §3.6.1, §3.13.1–3.13.2, §8.3). Нужна DATABASE_URL_TEST (таблицы очищаются!).

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createCombatService } = require('../../src/services/combatService');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerLifeHandlers } = require('../../src/handlers/life-handlers');
const { registerBuildingHandlers } = require('../../src/handlers/building-handlers');
const { registerInspirationHandlers } = require('../../src/handlers/inspiration-handlers');
const { createInspirationService } = require('../../src/services/inspirationService');
const { ensurePlayer } = require('../../src/services/playerService');
const gearService = require('../../src/services/gearService');
const houseService = require('../../src/services/houseService');
const { workModel } = require('../../src/views/workView');
const { renderMessage } = require('../../src/worker/sender');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const { BUILDINGS } = require('../../src/constants/buildings');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const USER = 7700;

describeDb('снаряжение и сводка (PostgreSQL)', () => {
  let clock; let activity; let bot; let ctx; let grove; let slime; let second; let hut;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, buildings, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    grove = (await database.query("SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id WHERE c.terrain = 'grove' AND NOT t.is_starter_zone ORDER BY abs(c.q) + abs(c.r) LIMIT 1")).rows[0];

    clock = createFakeClock(NEUTRAL_TIME);
    activity = createActivityService({ database, clock, rngFor: () => ({ next: () => 0 }) });
    bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const combat = createCombatService({ database, clock, rng: { next: () => 0 } });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerLifeHandlers(bot, { database, activity, combat, ...screen });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    registerInspirationHandlers(bot, { database, inspiration: createInspirationService({ database, clock }), ...screen });

    ({ slime } = await ensurePlayer(database, { userId: USER, firstName: 'T', language: 'ru' }));
    second = await players.createSlime(database, { houseId: slime.house_id, name: 'Второй', q: grove.q, r: grove.r });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, grove.q, grove.r]);
    slime = await players.getSlime(database, slime.id);
    hut = await land.createBuilding(database, { territoryId: grove.territory_id, q: grove.q, r: grove.r, kind: 'hut', houseId: slime.house_id });
    await land.setStatus(database, hut.id, 'active', { completedAt: clock.now(), durability: BUILDINGS.hut.durability });
    ctx = createCtx(USER);
  });

  afterAll(async () => { await database.close(); });
  beforeEach(async () => {
    await database.query('DELETE FROM items');
    await database.query('DELETE FROM outbox');
    await database.query("UPDATE slimes SET activity = NULL, state = 'alive'");
  });

  const last = () => ctx.out.edits.at(-1);
  const add = (typeKey, durability, s = slime) => items.addGear(database, s.id, { typeKey, durability });
  const bag = (s = slime) => items.listInventory(database, s.id);
  const toStorage = async (typeKey, durability) => {
    await add(typeKey, durability);
    const it = (await bag()).find((i) => i.type_key === typeKey && Number(i.durability) === durability);
    await database.transaction((db) => houseService.putToStorage(db, slime, it.id, 1, hut.id));
  };
  const wear = async (typeKey) => {
    const it = (await bag()).find((i) => i.type_key === typeKey);
    await items.equip(database, slime.id, it.id, require('../../src/constants/equipment').GEAR[typeKey].slot);
    return it.id;
  };
  const worn = async () => (await items.listEquipped(database, slime.id)).map((i) => i.type_key).sort();

  test('«Надеть лучшее» — из сумки и со склада здесь, топор под рощу; «Снять всё» — в сумку', async () => {
    await add('club', 40);
    await wear('club');
    await add('stone_pick', 60);
    await toStorage('stone_axe', 60);
    await toStorage('copper_sword', 100);
    await bot.sendCallback(ctx, 'a:gear');
    expect(buttons(last().extra)).toEqual(expect.arrayContaining(['a:eqb', `a:gear@${second.id}`]));
    expect(buttons(last().extra)).not.toContain('a:uqa'); // одна вещь — снимается своей кнопкой

    await bot.sendCallback(ctx, 'a:eqb');
    expect(await worn()).toEqual(['copper_sword', 'stone_axe']);
    expect(ctx.out.answers.at(-1).text).toContain('Медный меч');
    expect((await bag()).map((i) => i.type_key).sort()).toEqual(['club', 'stone_pick']); // снятое — в сумке
    expect(await houseService.listStorage(database, hut.id)).toHaveLength(0);
    await bot.sendCallback(ctx, 'a:eqb');
    expect(ctx.out.answers.at(-1).text).toContain('Лучше ничего нет');

    await bot.sendCallback(ctx, 'a:uqa');
    expect(await worn()).toEqual([]);
    expect(await bag()).toHaveLength(4);
  });

  test('в бою и погибшему переодеться нельзя', async () => {
    await add('club', 40);
    await database.query(`UPDATE slimes SET activity = '{"type":"fight"}' WHERE id = $1`, [slime.id]);
    await expect(gearService.wearBest(database, slime.id)).rejects.toMatchObject({ code: 'cannot' });
    await expect(gearService.takeOffAll(database, slime.id)).rejects.toMatchObject({ code: 'cannot' });
    await bot.sendCallback(ctx, 'a:eqb');
    expect(ctx.out.answers.at(-1)).toMatchObject({ show_alert: true });
    expect(await worn()).toEqual([]);
  });

  test('сломалась — исчезает, одно сообщение без починки; гибель ломает так же; инструмент помнит АФК', async () => {
    const gone = async () => (await database.query("SELECT payload FROM outbox WHERE payload->>'key' = 'gear.gone'")).rows.map((r) => r.payload);
    const fresh = async () => (await database.query('SELECT * FROM slimes WHERE id = $1', [slime.id])).rows[0];
    await database.query("DELETE FROM outbox");
    await add('stone_axe', 1);
    await add('club', 5);
    await wear('stone_axe');
    await wear('club');
    const equipped = await items.listEquipped(database, slime.id);
    await gearService.wear(database, slime, equipped);
    expect(await worn()).toEqual(['club']);
    expect(await bag()).toHaveLength(0);
    const [msg, ...rest] = await gone();
    expect(rest).toEqual([]);
    expect(msg.buttons.map((b) => b.data.split('@')[0])).toEqual(['a:gear']);
    expect(renderMessage(msg, 'ru')).toContain('Каменный топор — сломано и рассыпалось');
    expect((await fresh()).broken_tool).toBe('woodcutting');
    // Новый инструмент — поломка забыта.
    await add('stone_axe', 60);
    await wear('stone_axe');
    expect((await fresh()).broken_tool).toBeNull();

    // Штраф гибели: дубина рассыпалась, вещь с босса осталась с нулём, топор уцелел.
    await add('toad_cloak', 1);
    await wear('toad_cloak');
    const list = await gearService.wearShare(database, slime, 0.2);
    expect(list).toContainEqual({ typeKey: 'club', from: 4, to: 0 });
    expect(await worn()).toEqual(['stone_axe', 'toad_cloak']);
    expect(await gone()).toHaveLength(2);
    expect((await database.query("SELECT 1 FROM outbox WHERE payload->>'key' = 'gear.broke'")).rows).toHaveLength(1);
    await gearService.wearShare(database, slime, 0.2); // уже сломанная — без второго сообщения
    expect((await database.query("SELECT 1 FROM outbox WHERE payload->>'key' = 'gear.broke'")).rows).toHaveLength(1);
    await database.query('DELETE FROM outbox');
  });

  test('вещи новых боссов надеваются вместе с прежними и видны в своих слотах', async () => {
    const keys = ['pike_maw', 'clay_shell', 'berry_amulet', 'straw_wings', 'linen_wraps', 'baron_cap', 'reed_boat', 'boulder_boots'];
    for (const k of keys) await add(k, 100);
    await gearService.wearBest(database, slime.id);
    expect(await worn()).toEqual([...keys].sort());
    await bot.sendCallback(ctx, 'a:gear');
    for (const s of ['Амулет', 'Крылья', 'Щупальца', 'Шлем', 'Талисман', 'Ботинки']) expect(last().text).toContain(s);
    expect(last().text).not.toMatch(/undefined|item\.|slot\./);
  });

  test('миграция 0065: сломанное раньше убирает — кроме неразрушимого, целого и того, что чинят', async () => {
    const sql = require('fs').readFileSync(require('path').join(__dirname, '../../sql/migrations/0065_broken_gear.sql'), 'utf8');
    await add('copper_pick', 0);
    await wear('copper_pick');
    for (const [k, d] of [['club', 0], ['reed_hat', 0], ['ore_pick', 0], ['club', 7]]) await add(k, d);
    const hat = (await bag()).find((i) => i.type_key === 'reed_hat');
    await database.query('UPDATE slimes SET activity = $2 WHERE id = $1', [slime.id, JSON.stringify({ type: 'repair', itemId: Number(hat.id) })]);
    await database.query(sql);
    expect((await bag()).map((i) => [i.type_key, Number(i.durability)]).sort()).toEqual([['club', 7], ['ore_pick', 0], ['reed_hat', 0]]);
    expect(await worn()).toEqual([]);
    expect((await database.query('SELECT broken_tool FROM slimes WHERE id = $1', [slime.id])).rows[0].broken_tool).toBe('mining');
    await database.query('UPDATE slimes SET activity = NULL, broken_tool = NULL WHERE id = $1', [slime.id]);
  });

  test('неразрушимое: поломка — одно сообщение с починкой; на экранах «сломано», а не 0/120', async () => {
    await add('ent_club', 2);
    const id = await wear('ent_club');
    const one = async () => gearService.wear(database, slime, await items.listEquipped(database, slime.id));
    const sent = async () => (await database.query("SELECT payload FROM outbox WHERE payload->>'key' = 'gear.broke'")).rows;
    await one();
    expect(await sent()).toHaveLength(0);
    await one();
    const rows = await sent();
    expect(rows).toHaveLength(1);
    expect(rows[0].payload.buttons.map((b) => b.data.split('@')[0])).toEqual([`a:rp:${id}`, 'a:gear']);
    expect(renderMessage(rows[0].payload, 'ru')).toContain('Дубина древня — сломано и больше не действует');

    await bot.sendCallback(ctx, 'a:gear');
    expect(last().text).toContain('💔 сломано, не действует');
    expect(last().text).not.toContain('0/120');
    expect(last().text).toContain('♾️ неразрушимое');
    await bot.sendCallback(ctx, 'm:items');
    expect(last().text).toMatch(/Надето: .*Дубина древня 💔 сломано/);
  });

  test('Вещи: фильтр по категории; склад: фильтр остаётся в кнопках «взять»', async () => {
    await add('club', 40);
    for (const k of ['wood', 'stone', 'clay', 'herbs', 'berries', 'mushrooms', 'reed', 'flax']) await items.addToInventory(database, slime.id, { typeKey: k, quantity: 1 });
    await bot.sendCallback(ctx, 'm:items');
    expect(buttons(last().extra)).toEqual(expect.arrayContaining(['a:if:food', 'a:if:gear', 'a:if:raw']));
    await bot.sendCallback(ctx, 'a:if:gear');
    expect(last().text).toContain('Дубина');
    expect(last().text).not.toContain('Древесина');

    for (const it of await bag()) await database.transaction((db) => houseService.putToStorage(db, slime, it.id, 1, hut.id));
    await bot.sendCallback(ctx, `h:st:${hut.id}:0g`);
    const [club] = (await houseService.listStorage(database, hut.id)).filter((i) => i.type_key === 'club');
    expect(last().text).toMatch(/Дубина.*40\/60 · Натиск \+3,75/);
    expect(last().text).not.toContain('Древесина');
    expect(buttons(last().extra)).toEqual(expect.arrayContaining([`h:tk:${club.id}:1:${hut.id}:0g`, `h:st:${hut.id}@${second.id}`]));
    await bot.sendCallback(ctx, `h:tk:${club.id}:1:${hut.id}:0g`);
    expect((await bag()).map((i) => i.type_key)).toEqual(['club']);
  });

  test('склад: в ряду слаймов — только те, кто может им пользоваться', async () => {
    const { rows: near } = await database.query('SELECT q, r FROM cells WHERE territory_id = $1 AND (q, r) <> ($2, $3) ORDER BY q, r LIMIT 2', [grove.territory_id, grove.q, grove.r]);
    const store = await land.createBuilding(database, { territoryId: grove.territory_id, q: near[0].q, r: near[0].r, kind: 'storage', houseId: slime.house_id });
    await land.setStatus(database, store.id, 'active', { completedAt: clock.now(), durability: BUILDINGS.storage.durability });
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [second.id, near[1].q, near[1].r]);
    await bot.sendCallback(ctx, `h:st:${hut.id}`);
    expect(buttons(last().extra)).not.toContain(`h:st:${hut.id}@${second.id}`);
    // «Склад» обслуживает всю территорию, шалаш — свою клетку: правило SQL совпадает с storageHere.
    for (const b of [hut, await land.getBuilding(database, store.id)]) {
      const at = await houseService.slimesAtStorage(database, b);
      for (const id of [slime.id, second.id]) {
        const here = await houseService.storageHere(database, await players.getSlime(database, id), b.id);
        expect(at.includes(Number(id))).toBe(Boolean(here));
      }
    }
    await database.query("UPDATE buildings SET status = 'ruined' WHERE id = $1", [store.id]);
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [second.id, grove.q, grove.r]);
  });

  test('сводка: пять вкладок, строка на слайма; ремесло и навыки — с рядом слаймов', async () => {
    await add('club', 40);
    await wear('club');
    await items.addToInventory(database, second.id, { typeKey: 'wood', quantity: 7 });
    await bot.sendCallback(ctx, 's:list');
    expect(buttons(last().extra)).toContain('s:sum:where');
    const want = { where: 'Роща', doing: 'Второй', gear: 'Дубина 40/60', bag: 'Древесина ×7', state: '/100' };
    for (const [tab, text] of Object.entries(want)) {
      await bot.sendCallback(ctx, `s:sum:${tab}`);
      expect(last().text).toContain(text);
      expect(last().text).toContain('Второй');
      expect(buttons(last().extra)).toEqual(expect.arrayContaining(['s:sum:bag', `m:slime@${second.id}`, 's:list']));
    }
    for (const cb of ['a:cook', 'a:skills']) {
      await bot.sendCallback(ctx, cb);
      expect(buttons(last().extra)).toContain(`${cb}@${second.id}`);
    }
  });

  test('кнопка добычи показывает то же время, что и таймер; причины — до начала и во время', async () => {
    const res = (m) => m.resources.find((r) => r.resource === 'wood');
    const model = async () => workModel(database, await players.getSlime(database, slime.id), { now: clock.now() });
    const bare = res(await model());
    expect(bare.slow).toContain('gather.slow_no_tool_woodcutting');
    const act = await activity.startGather(slime.id, 'wood');
    expect(Math.round(act.minutes)).toBe(bare.minutes);
    await bot.sendCallback(ctx, 'm:work');
    expect(last().text).toContain('дольше: нет топора');
    await activity.stop(slime.id);

    await add('stone_axe', 60);
    await wear('stone_axe');
    const armed = res(await model());
    expect(armed.slow).not.toContain('gather.slow_no_tool_woodcutting');
    expect(armed.minutes).toBeLessThan(bare.minutes);
    expect(armed.chance).toBeGreaterThan(0);
  });
});
