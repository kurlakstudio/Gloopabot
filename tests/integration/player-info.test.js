// Информационная пачка фидбека (docs/feedback/2026-12-19-players.md, U8–U15, M5): добыча разбоя и
// захвата, жильцы и выселение, названия построек, убежища, «Последние дела», закрытые заготовки,
// участники указа, запас территории. Нужна DATABASE_URL_TEST (все таблицы в ней очищаются!).

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createAfkService } = require('../../src/services/afkService');
const { createCombatService } = require('../../src/services/combatService');
const { createScheduler } = require('../../src/worker/scheduler');
const { ensurePlayer } = require('../../src/services/playerService');
const { skip } = require('../../src/services/tutorialService');
const { renderMessage } = require('../../src/worker/sender');
const houseService = require('../../src/services/houseService');
const warService = require('../../src/services/warService');
const decreeService = require('../../src/services/decreeService');
const diaryService = require('../../src/services/diaryService');
const { workModel } = require('../../src/views/workView');
const { slimeView } = require('../../src/views/slimeView');
const { buildingView } = require('../../src/views/houseView');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerBuildingHandlers } = require('../../src/handlers/building-handlers');
const { registerHoldingsHandlers } = require('../../src/handlers/holdings-handlers');
const { registerAfkHandlers } = require('../../src/handlers/afk-handlers');
const { registerDecreeHandlers } = require('../../src/handlers/decree-handlers');
const players = require('../../src/repositories/players');
const events = require('../../src/repositories/events');
const reserves = require('../../src/repositories/reserves');
const items = require('../../src/repositories/items');
const land = require('../../src/repositories/land');
const world = require('../../src/repositories/world');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const MIN = 60 * 1000;

describeDb('информация для игрока (PostgreSQL)', () => {
  let clock;
  let activity;
  let scheduler;
  let bot;
  let lands; // [{ id, name, cells: [{q,r}] }] — ничьи территории вне стартовой зоны
  let nextUser = 71000;
  let nextLand = 0;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.INSPIRATION_MODE = 'test';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, buildings, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    lands = (await database.query(`
      SELECT t.id, t.name_ru AS name, json_agg(json_build_object('q', c.q, 'r', c.r) ORDER BY c.q, c.r) AS cells
        FROM territories t JOIN cells c ON c.territory_id = t.id AND c.terrain IN ('meadow', 'field')
       WHERE NOT t.is_starter_zone GROUP BY t.id HAVING count(*) >= 3 ORDER BY t.id`)).rows;
  });

  afterAll(async () => {
    delete process.env.INSPIRATION_MODE;
    await database.close();
  });

  beforeEach(async () => {
    clock = createFakeClock(NEUTRAL_TIME);
    const movement = createMovementService({ database, clock });
    activity = createActivityService({ database, clock, rngFor: () => ({ next: () => 0 }) });
    const combat = createCombatService({ database, clock });
    const afk = createAfkService({ database, clock, movement, activity, combat });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, 'slime.think': async () => 'done', [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, [movement.STEP_EVENT]: movement.handleStepEvent }
    });
    bot = createFakeBot();
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    for (const register of [registerBuildingHandlers, registerHoldingsHandlers, registerAfkHandlers, registerDecreeHandlers]) {
      register(bot, { database, movement, activity, afk, combat, ...screen });
    }
    await database.query('DELETE FROM outbox');
  });

  /** Новый род: слайм на клетке at, путь новичка пройден. */
  async function newSlime(at) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.transaction((db) => skip(db, nextUser));
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [slime.id, at.q, at.r]);
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  /** Ещё один слайм того же рода. */
  async function kin(slime, name, at) {
    const { id } = await players.createSlime(database, { houseId: slime.house_id, name, q: at.q, r: at.r });
    return players.getSlime(database, id);
  }
  async function built(kind, slime, tr, at) {
    const b = await land.createBuilding(database, { territoryId: tr.id, q: at.q, r: at.r, kind, houseId: slime.house_id });
    await land.setStatus(database, b.id, 'active', { completedAt: clock.now(), durability: 100 });
    return land.getBuilding(database, b.id);
  }
  const tx = (fn) => database.transaction(fn);
  const freshLand = () => lands[nextLand++];
  const last = (ctx) => ctx.out.edits.at(-1);
  const messages = async (userId) => (await database.query('SELECT payload FROM outbox WHERE chat_id = $1 ORDER BY id', [userId])).rows.map((r) => r.payload);

  test('разбой: список добычи обеим сторонам; пусто — «унести нечего» (U8)', async () => {
    const tr = freshLand();
    const owner = await newSlime(tr.cells[0]);
    const store = await built('manor', owner, tr, tr.cells[1]);
    await database.query("INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ('stone', 30, 'storage', $1)", [store.id]);
    const thief = await newSlime(tr.cells[1]);
    await activity.startBanditry(thief.id, store.id);
    clock.advance(31 * MIN);
    await scheduler.runOnce();
    const text = async (userId, key) => renderMessage((await messages(userId)).findLast((p) => p.key === key), 'ru');
    expect(await text(owner.userId, 'banditry.robbed')).toMatch(/Камень ×3/);
    expect(await text(thief.userId, 'banditry.done')).toMatch(/Камень ×3/);

    await database.query("DELETE FROM items WHERE container_type = 'storage' AND container_id = $1", [store.id]);
    await activity.startBanditry(thief.id, store.id);
    clock.advance(31 * MIN);
    await scheduler.runOnce();
    expect(await text(owner.userId, 'banditry.robbed_empty')).toContain('унести было нечего');
  });

  test('захват: обоим родам — название земли и перешедшие постройки; своё название — не новому владельцу (U8, U10)', async () => {
    const tr = freshLand();
    const def = await newSlime(tr.cells[0]);
    const att = await newSlime(tr.cells[0]);
    await land.setOwner(database, tr.id, def.house_id, clock.now());
    await built('manor', def, tr, tr.cells[0]);
    const store = await built('storage', def, tr, tr.cells[1]);
    await tx((db) => houseService.renameBuilding(db, def, store.id, 'Кладовка'));
    const { rows: [w] } = await database.query(
      `INSERT INTO wars (attacker_house_id, defender_house_id, casus, target_territory_id, last_presence_at, started_at)
       VALUES ($1, $2, 'conquest', $3, $4, $4) RETURNING *`, [att.house_id, def.house_id, tr.id, clock.now()]);
    await database.query("UPDATE buildings SET durability = 1 WHERE territory_id = $1 AND kind = 'manor'", [tr.id]);
    const hit = await tx((db) => warService.siegeHit(db, w, 0, clock.now()));
    expect(hit).toMatchObject({ captured: true, territory: { ru: tr.name } });
    for (const u of [def, att]) {
      const text = renderMessage((await messages(u.userId)).find((p) => p.key === 'war.end_captured'), 'ru');
      expect(text).toContain(`«${tr.name}»`);
      expect(text).toContain('Склад');
    }
    expect(await land.getBuilding(database, store.id)).toMatchObject({ house_id: att.house_id, name: null });
  });

  test('жильцы: список в карточке, выселить своего издалека; снявшего за монеты и чужую постройку — нельзя (U9)', async () => {
    const tr = freshLand();
    const me = await newSlime(tr.cells[0]);
    const friend = await kin(me, 'Сосед', tr.cells[0]);
    const guest = await newSlime(tr.cells[0]);
    const hut = await built('manor', me, tr, tr.cells[0]);
    for (const s of [me, friend]) await tx((db) => houseService.settleHome(db, s, hut.id, clock.now()));
    await database.query("INSERT INTO shelters (slime_id, building_id, paid_until) VALUES ($1, $2, now() + interval '1 day')", [guest.id, hut.id]);
    const ctx = createCtx(me.userId);
    await bot.sendCallback(ctx, `h:bd:${hut.id}`);
    expect(last(ctx).text).toContain('• Сосед');
    expect(last(ctx).text).toMatch(/снимает, ещё/);
    await bot.sendCallback(ctx, `h:ev:${hut.id}`);
    expect(buttons(last(ctx).extra)).toEqual([`h:ev:${hut.id}:${me.id}`, `h:ev:${hut.id}:${friend.id}`, `h:bd:${hut.id}`]);

    // Спит дома — досыпает гостем: место занято до пробуждения.
    await database.query('UPDATE slimes SET fatigue = 60 WHERE id = $1', [friend.id]);
    await activity.startSleep(friend.id);
    await bot.sendCallback(ctx, `h:ev:${hut.id}:${friend.id}`);
    expect(await houseService.shelterOf(database, friend.id)).toBeFalsy();
    expect((await players.getSlime(database, friend.id)).activity).toMatchObject({ type: 'sleep' });
    expect((await houseService.residents(database, hut.id, clock.now())).find((r) => r.id === Number(friend.id))).toMatchObject({ guest: true });

    await expect(tx((db) => houseService.evict(db, me, hut.id, guest.id, new Date()))).rejects.toMatchObject({ code: 'paid_guest' });
    await expect(tx((db) => houseService.evict(db, me, hut.id, friend.id, new Date()))).rejects.toMatchObject({ code: 'not_resident' });
    await expect(tx((db) => houseService.evict(db, guest, hut.id, me.id, new Date()))).rejects.toMatchObject({ code: 'no_access' });
  });

  test('название постройки: текстом, до 24 символов, видит только свой род; убежища — ближние первыми (U10, U11)', async () => {
    const tr = freshLand();
    const me = await newSlime(tr.cells[0]);
    const far = await built('manor', me, tr, tr.cells[2]);
    const near = await built('hut', me, tr, tr.cells[0]);
    await tx((db) => houseService.settleHome(db, me, near.id, clock.now()));
    const ctx = createCtx(me.userId);
    await bot.sendCallback(ctx, `h:nm:${near.id}`);
    await bot.sendText(ctx, 'я'.repeat(25));
    expect(ctx.out.replies.at(-1).text).toContain('до 24 символов');
    await bot.sendText(ctx, '<b>Норка</b>'); // название видят все в летописи: разметка и ссылки не проходят
    expect(ctx.out.replies.at(-1).text).toContain('не подходит');
    await bot.sendText(ctx, '  Норка  ');
    expect(ctx.out.replies.at(-1).text).toContain('«Норка»');
    await bot.sendCallback(ctx, `h:bd:${near.id}`);
    expect(last(ctx).text).toContain('Норка');

    await bot.sendCallback(ctx, 'h:hs');
    const { text } = last(ctx);
    expect(text.indexOf('Норка')).toBeLessThan(text.indexOf('Усадьба'));
    expect(text.match(/ночует здесь/g)).toHaveLength(1);
    expect(buttons(last(ctx).extra)).toEqual(expect.arrayContaining([`h:bd:${near.id}`, `h:bd:${far.id}`]));

    const other = await newSlime(tr.cells[0]);
    const octx = createCtx(other.userId);
    await bot.sendCallback(octx, `h:bd:${near.id}`);
    expect(last(octx).text).not.toContain('Норка');
    await expect(tx((db) => houseService.renameBuilding(db, other, near.id, 'Моё'))).rejects.toMatchObject({ code: 'no_access' });

    // Сайт: те же данные.
    const user = await players.getUser(database, me.userId);
    const m = { user, house: { id: me.house_id } };
    expect((await slimeView(database, m, me.id)).shelters.map((s) => [s.id, s.mine])).toEqual([[Number(near.id), true], [Number(far.id), false]]);
    const card = await buildingView(database, m, me.id, near.id);
    expect(card).toMatchObject({ name: 'Норка', nameRules: { price: 5 }, shelter: { residents: [{ id: Number(me.id) }] } });
    expect(card.actions.map((a) => a.name)).toEqual(expect.arrayContaining(['building_name', 'evict']));

    await bot.sendCallback(ctx, `h:nmx:${near.id}`);
    expect((await land.getBuilding(database, near.id)).name).toBeNull();
  });

  test('«Последние дела»: экран и строка в карточке свободного слайма (U12)', async () => {
    const me = await newSlime(lands[0].cells[0]);
    const add = (type, params) => events.addJournalEntry(database, { houseId: me.house_id, slimeId: me.id, type, params });
    await add('sleep.done', { shelter: true });
    await add('notes.secret', {});
    await add('gather.success', { resource: 'berries', quantity: 4 });
    expect((await diaryService.recent(database, me)).map((e) => e.key)).toEqual(['diary.gather', 'diary.sleep_shelter']);
    const ctx = createCtx(me.userId);
    await bot.sendCallback(ctx, 'm:slime');
    expect((last(ctx) || ctx.out.replies.at(-1)).text).toMatch(/🕐 .*добыл: 🫐 Ягоды ×4/);
    await bot.sendCallback(ctx, 's:log');
    expect(last(ctx).text).toContain('выспался в убежище');
    expect(last(ctx).text).not.toContain('notes.secret');
  });

  test('закрытые заготовки — отдельным экраном с нужным навыком (U14)', async () => {
    const me = await newSlime(lands[0].cells[0]);
    await items.saveSkill(database, me.id, 'cooking', { practice: 5, manual_successes: 5, mastered_at: new Date() }, new Date());
    const ctx = createCtx(me.userId);
    await bot.sendCallback(ctx, 'k:add');
    const data = buttons(last(ctx).extra);
    expect(data).toEqual(expect.arrayContaining(['k:p:own', 'k:addl']));
    expect(data).not.toContain('k:p:forage_eat');
    await bot.sendCallback(ctx, 'k:addl');
    expect(last(ctx).text).toContain('нужно: Собирательство');
  });

  test('указ: до издания видно, кто пойдёт и почему нет; свободные начинают сразу, занятые игроком — нет (U15)', async () => {
    const tr = freshLand();
    const free = await newSlime(tr.cells[0]);
    await land.setOwner(database, tr.id, free.house_id, clock.now());
    await built('storage', free, tr, tr.cells[1]);
    const names = { busy: 'Занятый', deaf: 'Глухой', hold: 'Столбик', novice: 'Новичок' };
    const s = {};
    for (const [k, name] of Object.entries(names)) s[k] = await kin(free, name, tr.cells[0]);
    for (const x of [free, s.busy, s.deaf, s.hold]) await items.saveSkill(database, x.id, 'foraging', { practice: 5, manual_successes: 5, mastered_at: new Date() }, new Date());
    await database.query('UPDATE slimes SET decree_exempt = true WHERE id = $1', [s.deaf.id]);
    await database.query('UPDATE slimes SET hold = true WHERE id = $1', [s.hold.id]);
    await database.query('UPDATE slimes SET fatigue = 60 WHERE id = $1', [s.busy.id]);
    await activity.startSleep(s.busy.id);

    const who = Object.fromEntries((await decreeService.previewFor(database, free.house_id, 'food')).map((x) => [x.slime.id, [x.status, x.reason]]));
    expect(who).toEqual({
      [free.id]: ['join', null], [s.busy.id]: ['later', null], [s.deaf.id]: ['skip', 'exempt'], [s.hold.id]: ['skip', 'hold'], [s.novice.id]: ['join', null] // освоение для указа не нужно (2026-12-26)
    });
    const ctx = createCtx(free.userId);
    await bot.sendCallback(ctx, 'dc:v:food');
    expect(last(ctx).text).toMatch(/Свободны, начнут сразу \(2\)/);
    expect(last(ctx).text).toContain('вне указов: Глухой');
    expect((await players.getSlime(database, free.id)).autoplay_since).toBeNull(); // просмотр ничего не меняет

    await require('../../src/repositories/treasury').add(database, free.house_id, 'coin_copper', 10); // указ платный (GDD §3.15.1)
    await bot.sendCallback(ctx, 'dc:k:food');
    expect(ctx.out.answers.at(-1)).toContain('взялись сразу: 2');
    expect((await players.getSlime(database, free.id)).autoplay_since).not.toBeNull();
    expect((await players.getSlime(database, s.novice.id)).autoplay_since).not.toBeNull();
    for (const x of [s.busy, s.deaf, s.hold]) expect((await players.getSlime(database, x.id)).autoplay_since).toBeNull();
    const { rows } = await database.query("SELECT 1 FROM scheduled_events WHERE type = 'slime.think' AND (payload->>'slimeId')::bigint = $1", [free.id]);
    expect(rows).toHaveLength(1);
  });

  test('запас: примерное число в «Делах», на исходе — предупреждение, и после добычи тоже (M5)', async () => {
    const tr = freshLand();
    const me = await newSlime(tr.cells[0]);
    const cell = await world.getCellInfo(database, me.q, me.r);
    const res = (await workModel(database, me, { now: clock.now() })).resources.find((r) => r.inSeason && r.reserve);
    expect(res.reserve.boss).toBeNull();
    await tx(async (db) => {
      await reserves.lockReserve(db, cell.territory_id, res.resource);
      await reserves.setReserve(db, cell.territory_id, res.resource, 8);
    });
    const low = (await workModel(database, me, { now: clock.now() })).resources.find((r) => r.resource === res.resource);
    expect(low.reserve).toMatchObject({ amount: 8, boss: expect.any(String) });
    const ctx = createCtx(me.userId);
    await bot.sendCallback(ctx, 'm:work');
    expect((last(ctx) || ctx.out.replies.at(-1)).text).toContain('на исходе (≈8 из');

    await activity.startGather(me.id, res.resource);
    clock.advance(6 * 60 * MIN);
    await scheduler.runOnce();
    const msg = (await messages(me.userId)).find((p) => p.key === 'gather.success');
    expect(renderMessage(msg, 'ru')).toMatch(/на исходе .*проснётся/);
  });
});
