// Интеграция слоя 9a: страны, титулы, налог, конфискация, мировой аукцион (техдизайн слоя 9).
// Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createScheduler } = require('../../src/worker/scheduler');
const { registerRealmHandlers } = require('../../src/handlers/realm-handlers');
const { registerAuctionHandlers } = require('../../src/handlers/auction-handlers');
const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const realmService = require('../../src/services/realmService');
const politics = require('../../src/services/politicsService');
const war = require('../../src/services/warService');
const landService = require('../../src/services/landService');
const auction = require('../../src/services/auctionService');
const realm = require('../../src/repositories/realm');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const items = require('../../src/repositories/items');
const world = require('../../src/repositories/world');
const inspirationRepo = require('../../src/repositories/inspiration');
const { BUILDINGS } = require('../../src/constants/buildings');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const DAY = 24 * 60 * 60 * 1000;
const zeroRng = { next: () => 0 };

describeDb('слой 9a: страны и аукцион (PostgreSQL)', () => {
  let clock;
  let activity;
  let scheduler;
  let district; // территории одного района вне стартовой зоны
  let outside; // территории вне этого района — чтобы дать роду страну, не трогая титулы района
  const prevMode = process.env.INSPIRATION_MODE;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    delete process.env.INSPIRATION_MODE;
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, slime_perks, quest_mastery, quests, pvp_fights, outlaws, casus_belli,
      auction_lots, titles, realm_invites, outbox, journal_entries, world_firsts, payments, inspiration_activations, trades,
      market_accounts, market_lots, shelters, site_contributions, buildings, raid_damage, raid_bosses, territory_reserves,
      slimes, houses, scheduled_events, cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    const { rows } = await database.query(`SELECT id, district_id FROM territories WHERE NOT is_starter_zone AND district_id =
      (SELECT district_id FROM territories WHERE NOT is_starter_zone GROUP BY district_id HAVING count(*) >= 5 ORDER BY district_id LIMIT 1)
      ORDER BY id`);
    district = rows;
    ({ rows: outside } = await database.query(`SELECT id FROM territories WHERE NOT is_starter_zone AND district_id <> $1 ORDER BY id LIMIT 4`,
      [district[0].district_id]));
  });

  afterAll(async () => {
    if (prevMode !== undefined) process.env.INSPIRATION_MODE = prevMode;
    await database.close();
  });

  beforeEach(async () => {
    clock = createFakeClock(NEUTRAL_TIME);
    activity = createActivityService({ database, clock, rngFor: () => zeroRng });
    scheduler = createScheduler({
      database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
      handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent,
        [auction.END_EVENT]: (db, e) => auction.handleEndEvent(db, e, clock.now()) }
    });
    await database.query('DELETE FROM outbox');
  });

  let nextUser = 10000;
  async function newHouse() {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    return { slime: { ...(await players.getSlime(database, slime.id)), userId: nextUser }, houseId: slime.house_id, userId: nextUser };
  }
  const tx = (fn) => database.transaction(fn);
  const own = (territoryId, houseId) => tx((db) => land.setOwner(db, territoryId, houseId, clock.now()));

  let A; let B; let C;

  test('присяга и приглашение; круг присяг и второй господин — нельзя', async () => {
    A = await newHouse(); B = await newHouse(); C = await newHouse();
    // Присягают только барону или выше, зовёт вассалов только барон или выше (GDD §3.8.3–3.8.4).
    await expect(tx((db) => realmService.propose(db, A.houseId, B.houseId, 'oath'))).rejects.toMatchObject({ code: 'target_no_title' });
    await expect(tx((db) => realmService.propose(db, B.houseId, C.houseId, 'invite'))).rejects.toMatchObject({ code: 'no_title' });
    await own(outside[0].id, B.houseId);
    const inv = await tx((db) => realmService.propose(db, A.houseId, B.houseId, 'oath'));
    await expect(tx((db) => realmService.respond(db, A.houseId, inv.id, true))).rejects.toMatchObject({ code: 'not_yours' });
    await tx((db) => realmService.respond(db, B.houseId, inv.id, true));
    expect((await realm.getHouse(database, A.houseId)).liege_house_id).toBe(B.houseId);
    await expect(tx((db) => realmService.propose(db, B.houseId, A.houseId, 'oath'))).rejects.toMatchObject({ code: 'cycle' });
    await expect(tx((db) => realmService.propose(db, C.houseId, A.houseId, 'invite'))).rejects.toMatchObject({ code: 'has_liege' });
    const inv2 = await tx((db) => realmService.propose(db, B.houseId, C.houseId, 'invite'));
    await tx((db) => realmService.respond(db, C.houseId, inv2.id, true));
    expect((await realm.directVassals(database, B.houseId)).map((h) => h.id).sort()).toEqual([A.houseId, C.houseId].sort());
  });

  test('титулы по контролю: графство — у вассала с большинством; у господина — его поддерево', async () => {
    const half = Math.floor(district.length / 2) + 1;
    for (const t of district.slice(0, half)) await own(t.id, A.houseId);
    const county = (await realm.titlesOf(database, A.houseId)).find((t) => t.kind === 'county');
    expect(county.unit_id).toBe(district[0].district_id);
    expect(await realm.titlesOf(database, B.houseId)).toHaveLength(0);
    // Земли поровну у двух вассалов — графство у господина, чьё поддерево держит большинство.
    for (const [i, t] of district.slice(0, half).entries()) await own(t.id, i % 2 ? C.houseId : A.houseId);
    expect((await realm.titlesOf(database, B.houseId)).map((t) => t.kind)).toContain('county');
  });

  test('налог: доля добычи вассала на его земле — господину', async () => {
    const tid = district[0].id;
    await own(tid, A.houseId);
    await tx((db) => realmService.setTax(db, B.houseId, A.houseId, 20));
    await expect(tx((db) => realmService.setTax(db, C.houseId, A.houseId, 10))).rejects.toMatchObject({ code: 'not_vassal' });
    const t = await land.getTerritory(database, tid);
    // Чужой слайм на земле вассала налог не платит (у него — пошлина), свой — платит.
    expect(await tx((db) => realmService.taxOn(db, t, C.houseId, 10, () => 0))).toBeNull();
    const tax = await tx((db) => realmService.taxOn(db, t, A.houseId, 10, () => 0));
    expect(tax).toEqual({ liegeId: B.houseId, tax: 2 });
  });

  test('конфискация: у вассала без вдохновения — земля господину; у правителя — ничья, вассалы свободны', async () => {
    const t = district[district.length - 1];
    await own(t.id, A.houseId);
    await database.query('UPDATE slimes SET inspired_until = $2 WHERE house_id = $1', [A.houseId, new Date(clock.now().getTime() - 4 * DAY)]);
    await tx((db) => landService.checkLand(db, clock.now()));
    expect((await land.getTerritory(database, t.id)).owner_house_id).toBe(B.houseId);

    await database.query('UPDATE slimes SET inspired_until = $2 WHERE house_id = $1', [B.houseId, new Date(clock.now().getTime() - 4 * DAY)]);
    await database.query('UPDATE slimes SET inspired_until = $2 WHERE house_id <> $1', [B.houseId, new Date(clock.now().getTime() + 30 * DAY)]);
    await tx((db) => landService.checkLand(db, clock.now()));
    expect((await land.getTerritory(database, t.id)).owner_house_id).toBeNull();
    expect((await realm.getHouse(database, A.houseId)).liege_house_id).toBeNull();
  });

  test('аукцион земли: ставки в эскроу, перебили — вернулось, выкуп — сразу; сбор 10 % сгорает', async () => {
    const seller = await newHouse();
    const t = district[0];
    await own(t.id, seller.houseId);
    const st = await land.createBuilding(database, { territoryId: t.id, q: 0, r: 0, kind: 'storage', houseId: seller.houseId });
    await land.setStatus(database, st.id, 'active', { durability: BUILDINGS.storage.durability });
    const lot = await tx((db) => auction.list(db, seller.houseId, { kind: 'territory', territoryId: t.id, startDays: 7, buyoutDays: 30, days: 3, now: clock.now() }));
    await expect(tx((db) => auction.list(db, seller.houseId, { kind: 'territory', territoryId: t.id, startDays: 7, days: 3, now: clock.now() })))
      .rejects.toMatchObject({ code: 'on_auction' });
    const b1 = await newHouse();
    const b2 = await newHouse();
    await inspirationRepo.addStock(database, b1.houseId, 'inspiration_7d', 2);
    await inspirationRepo.addStock(database, b2.houseId, 'inspiration_30d', 2);
    await expect(tx((db) => auction.bid(db, b1.houseId, lot.id, 5, clock.now()))).rejects.toMatchObject({ code: 'low_bid' });
    await tx((db) => auction.bid(db, b1.houseId, lot.id, 7, clock.now()));
    expect(await inspirationRepo.listStock(database, b1.houseId)).toEqual([{ type_key: 'inspiration_7d', quantity: 1 }]);
    await expect(tx((db) => auction.cancel(db, seller.houseId, lot.id, clock.now()))).rejects.toMatchObject({ code: 'has_bids' });
    // Ставка 8 дней 30-дневным предметом: в эскроу 8, сдача 22 — предметами помельче.
    await tx((db) => auction.bid(db, b2.houseId, lot.id, 8, clock.now()));
    expect(await inspirationRepo.listStock(database, b1.houseId)).toEqual([{ type_key: 'inspiration_7d', quantity: 2 }]);
    const left = await auction.stockCounts(database, b2.houseId);
    expect(left).toEqual({ inspiration_30d: 1, inspiration_7d: 3, inspiration_1d: 1 });
    expect(await tx((db) => auction.bid(db, b2.houseId, lot.id, 30, clock.now()))).toEqual({ bought: true });
    expect((await land.getTerritory(database, t.id)).owner_house_id).toBe(b2.houseId);
    expect((await land.getBuilding(database, st.id)).house_id).toBe(b2.houseId);
    // Продавец: 30 − 3 (сбор) = 27 дней предметами.
    const got = await auction.stockCounts(database, seller.houseId);
    expect(30 * (got.inspiration_30d || 0) + 7 * (got.inspiration_7d || 0) + (got.inspiration_1d || 0)).toBe(27);
  });

  test('аукцион слайма: со всем, что у него есть; последнего не продать; без ставок — не продан', async () => {
    const seller = await newHouse();
    await expect(tx((db) => auction.list(db, seller.houseId, { kind: 'slime', slimeId: seller.slime.id, startDays: 1, days: 1, now: clock.now() })))
      .rejects.toMatchObject({ code: 'last_slime' });
    const second = await players.createSlime(database, { houseId: seller.houseId, name: 'Продажный Слайм 1', q: 0, r: 0 });
    await items.addToInventory(database, second.id, { typeKey: 'wood', quantity: 4 });
    await items.saveSkill(database, second.id, 'mining', { practice: 40, manual_successes: 5, mastered_at: clock.now() }, clock.now());
    const lot = await tx((db) => auction.list(db, seller.houseId, { kind: 'slime', slimeId: second.id, startDays: 1, days: 1, now: clock.now() }));
    const buyer = await newHouse();
    await inspirationRepo.addStock(database, buyer.houseId, 'inspiration_1d', 2);
    await tx((db) => auction.bid(db, buyer.houseId, lot.id, 2, clock.now()));
    clock.advance(DAY + 1000);
    await scheduler.runOnce();
    const s = await players.getSlime(database, second.id);
    expect(s.house_id).toBe(buyer.houseId);
    expect(s.ordinal).toBe(2);
    expect((await items.countByType(database, second.id)).wood).toBe(4);
    expect((await items.getSkill(database, second.id, 'mining')).mastered_at).not.toBeNull();

    const lot2 = await tx((db) => auction.list(db, buyer.houseId, { kind: 'slime', slimeId: second.id, startDays: 7, days: 1, now: clock.now() }));
    clock.advance(DAY + 1000);
    await scheduler.runOnce();
    expect((await auction.getLot(database, lot2.id)).status).toBe('unsold');
  });

  test('экраны: 👑 Страна и 🏛 Аукцион', async () => {
    const bot = createFakeBot();
    registerRealmHandlers(bot, { database, currentSlime: async () => null });
    registerAuctionHandlers(bot, { database });
    // После распада страны (конфискация у правителя) A и C независимы: A зовёт C к себе.
    // A потерял землю при конфискации: страны нет — только подсказка и присяга.
    const d = createCtx(A.userId);
    await bot.sendCallback(d, 'rl:o');
    expect(d.out.edits[0].text).toContain('нет страны');
    expect(buttons(d.out.edits[0].extra)).toEqual(['rl:oath', 'rl:rt:c', 'rl:f', 'm:slime']);
    await bot.sendCallback(d, 'rl:inv');
    expect(d.out.answers.at(-1)).toMatchObject({ show_alert: true });
    await own(outside[1].id, A.houseId);
    await bot.sendCallback(d, 'rl:o');
    expect(d.out.edits.at(-1).text).toContain('правитель');
    await bot.sendCallback(d, 'rl:inv');
    await bot.sendText(d, C.slime.name);
    expect(d.out.replies.map((r) => r.text).join('\n')).toContain('Предложение отправлено');
    const ctx = createCtx(C.userId);
    await bot.sendCallback(ctx, 'rl:o');
    const inv = buttons(ctx.out.edits[0].extra).find((b) => b.startsWith('rl:y:'));
    await bot.sendCallback(ctx, inv);
    expect(ctx.out.edits.at(-1).text).toContain('Господин');

    const seller = await newHouse();
    await own(district[1].id, seller.houseId);
    const s = createCtx(seller.userId);
    await bot.sendCallback(s, 'au:o');
    await bot.sendCallback(s, 'au:n:-:-:-:-:-');
    expect(buttons(s.out.edits[1].extra)).toContain(`au:n:t:${district[1].id}:-:-:-`);
    for (const x of [`au:n:t:${district[1].id}:-:-:-`, `au:n:t:${district[1].id}:7:-:-`, `au:n:t:${district[1].id}:7:0:-`, `au:n:t:${district[1].id}:7:0:3`]) {
      await bot.sendCallback(s, x);
    }
    expect(s.out.answers.pop()).toContain('выставлен');
    const lots = await auction.openLots(database, clock.now());
    expect(lots.some((l) => l.territory_id === district[1].id)).toBe(true);
  });

  test('название страны: даёт правитель текстом; видят вассалы и подпись владельца земли', async () => {
    const bot = createFakeBot();
    registerRealmHandlers(bot, { database, currentSlime: async () => null });
    const ruler = await newHouse();
    const vassal = await newHouse();
    // Без земли назвать страну нельзя (баг 2026-12-11: новичок назвал «страну» без усадьбы).
    const r0 = createCtx(ruler.userId);
    await bot.sendCallback(r0, 'rl:o');
    expect(buttons(r0.out.edits.at(-1).extra)).not.toContain('rl:rn');
    await bot.sendCallback(r0, 'rl:rn');
    expect(r0.out.answers.at(-1)).toMatchObject({ show_alert: true });
    await bot.sendText(r0, 'Улей');
    expect((await realm.getHouse(database, ruler.houseId)).realm_name).toBeNull();
    // Земля у вассала — у страны правителя есть земля, имя дать можно.
    await own(outside[2].id, vassal.houseId);
    await database.query('UPDATE houses SET liege_house_id = $2 WHERE id = $1', [vassal.houseId, ruler.houseId]);
    const r = createCtx(ruler.userId);
    await bot.sendCallback(r, 'rl:o');
    expect(r.out.edits.at(-1).text).toContain('нет названия');
    expect(buttons(r.out.edits.at(-1).extra)).toContain('rl:rn');
    await bot.sendCallback(r, 'rl:rn');
    await bot.sendText(r, '  Слизистая  Империя ');
    expect(r.out.replies.some((x) => x.text.includes('Слизистая Империя'))).toBe(true);
    // Вассал видит название и кнопки переименования у него нет.
    const v = createCtx(vassal.userId);
    await bot.sendCallback(v, 'rl:o');
    expect(v.out.edits.at(-1).text).toContain('Страна: <b>«Слизистая Империя»</b>');
    expect(buttons(v.out.edits.at(-1).extra)).not.toContain('rl:rn');
    await bot.sendCallback(v, 'rl:rn');
    expect(v.out.answers.at(-1)).toMatchObject({ show_alert: true });
    // Земля вассала — «страна …» в подписи владельца; у вассала — титул барона этой земли.
    await own(district[0].id, vassal.houseId);
    await bot.sendCallback(v, 'rl:o');
    expect(v.out.edits.at(-1).text).toContain('🏡 Барон:');
    const info = await land.ownerInfo(database, district[0].id);
    expect(info.realm_name).toBe('Слизистая Империя');
    // Занятое название — нельзя.
    const other = await newHouse();
    await own(outside[3].id, other.houseId);
    const o = createCtx(other.userId);
    await bot.sendCallback(o, 'rl:rn');
    await bot.sendText(o, 'слизистая империя');
    expect(o.out.replies.at(-1).text).toContain('уже у другой страны');
  });

  test('/admin_land: off снимает землю и господина, on даёт ничью; идемпотентно; не админу — тишина', async () => {
    const bot = createFakeBot();
    registerAdminHandlers(bot, { database });
    registerRealmHandlers(bot, { database, currentSlime: async () => null });
    const prevAdmins = process.env.ADMIN_IDS;
    const me = await newHouse();
    const liege = await newHouse();
    process.env.ADMIN_IDS = String(me.userId);
    await own(outside[0].id, liege.houseId);
    await database.query('UPDATE houses SET liege_house_id = $2 WHERE id = $1', [me.houseId, liege.houseId]);
    const st = await land.createBuilding(database, { territoryId: district[2].id, q: 7, r: -7, kind: 'storage', houseId: me.houseId });
    await land.setStatus(database, st.id, 'active', { durability: BUILDINGS.storage.durability });
    await own(district[2].id, me.houseId);
    const c = createCtx(me.userId);
    const send = async (arg) => { c.match = arg; await bot.sendCommand(c, 'admin_land'); return c.out.replies.at(-1).text; };

    expect(await send('nonsense')).toContain('/admin_land off');
    expect(await send('off')).toContain('территорий: 1');
    expect((await land.getTerritory(database, district[2].id)).owner_house_id).toBeNull();
    expect((await land.getBuilding(database, st.id)).status).toBe('abandoned');
    expect((await realm.getHouse(database, me.houseId)).liege_house_id).toBeNull();
    expect(await send('off')).toContain('и так нет');
    await bot.sendCallback(c, 'rl:o');
    expect(c.out.edits.at(-1).text).toContain('нет страны');

    expect(await send(`on ${outside[0].id}`)).toContain('не подходит');
    expect(await send('on')).toContain('Роду дана территория');
    expect(await realm.hasRealm(database, me.houseId)).toBe(true);
    expect(await send('on')).toContain('уже есть земля');
    await bot.sendCallback(c, 'rl:o');
    expect(buttons(c.out.edits.at(-1).extra)).toContain('rl:rn');

    const stranger = createCtx(liege.userId);
    stranger.match = 'off';
    await bot.sendCommand(stranger, 'admin_land');
    expect(stranger.out.replies).toHaveLength(0);
    expect((await land.getTerritory(database, outside[0].id)).owner_house_id).toBe(liege.houseId);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('рыцарь (GDD §3.8.3–3.8.4): безземельный присягает барону; не платит, не зовёт вассалов; уходит сам или отпущен; усадьба — барон', async () => {
    const bot = createFakeBot();
    registerRealmHandlers(bot, { database, currentSlime: async () => null });
    const liege = await newHouse(); const knight = await newHouse(); const other = await newHouse();
    await own(outside[2].id, liege.houseId);
    const inv = await tx((db) => realmService.propose(db, knight.houseId, liege.houseId, 'oath'));
    await database.query('DELETE FROM outbox');
    await tx((db) => realmService.respond(db, liege.houseId, inv.id, true));
    expect(await realm.isKnight(database, knight.houseId)).toBe(true);
    expect(await realm.isKnight(database, liege.houseId)).toBe(false);
    // Летопись: присяга с титулом «рыцарь».
    process.env.WORLD_FEED_CHAT_ID = process.env.WORLD_FEED_CHAT_ID || '-100777';
    const { rows: feed } = await database.query("SELECT payload FROM outbox WHERE kind = 'feed' AND payload->>'key' = 'feed.oath' ORDER BY id DESC LIMIT 1");
    if (feed.length) expect(feed[0].payload.keys.rank).toBe('realm.rank_knight');

    // Экран рыцаря: титул, страна, «Покинуть»; никаких приглашений, союзов, войн.
    const k = createCtx(knight.userId);
    await bot.sendCallback(k, 'rl:o');
    expect(k.out.edits.at(-1).text).toContain('🛡 <b>Рыцарь</b>');
    expect(buttons(k.out.edits.at(-1).extra)).toEqual(['rl:leave', 'rl:rt:c', 'rl:f', 'm:slime']);
    // Экран господина: рыцарь помечен, вместо налога — «Отпустить».
    const l = createCtx(liege.userId);
    await bot.sendCallback(l, 'rl:o');
    expect(l.out.edits.at(-1).text).toContain('🛡 «');
    expect(buttons(l.out.edits.at(-1).extra)).toContain(`rl:rel:${knight.houseId}`);
    expect(buttons(l.out.edits.at(-1).extra)).not.toContain(`rl:tx:${knight.houseId}`);
    // Рыцарь вассалов не держит, ему не присягнуть; налога с него нет.
    await expect(tx((db) => realmService.propose(db, knight.houseId, other.houseId, 'invite'))).rejects.toMatchObject({ code: 'no_title' });
    await expect(tx((db) => realmService.propose(db, other.houseId, knight.houseId, 'oath'))).rejects.toMatchObject({ code: 'target_no_title' });
    await bot.sendCallback(k, 'rl:inv');
    expect(k.out.answers.at(-1)).toMatchObject({ show_alert: true });
    await tx((db) => realmService.setTax(db, liege.houseId, knight.houseId, 20));
    const t = await land.getTerritory(database, outside[2].id);
    expect(await tx((db) => realmService.taxOn(db, t, knight.houseId, 10, () => 0))).toBeNull();
    // Пошлины на земле своей страны рыцарь не платит (GDD §3.8.1).
    await land.setAccess(database, outside[2].id, { access: 'closed' });
    const cell = (await database.query('SELECT q, r, territory_id FROM cells WHERE territory_id = $1 LIMIT 1', [outside[2].id])).rows[0];
    expect((await landService.gatherAccess(database, cell, { house_id: knight.houseId, id: knight.slime.id })).blocker).toBeNull();
    expect((await landService.gatherAccess(database, cell, { house_id: other.houseId, id: other.slime.id })).blocker).toBe('land_closed');

    // Уход: вопрос → ушёл свободно; господину — сообщение.
    await bot.sendCallback(k, 'rl:leave');
    expect(buttons(k.out.edits.at(-1).extra)).toEqual(['rl:leaveok', 'rl:o']);
    await database.query('DELETE FROM outbox');
    await bot.sendCallback(k, 'rl:leaveok');
    expect((await realm.getHouse(database, knight.houseId)).liege_house_id).toBeNull();
    expect(k.out.edits.at(-1).text).toContain('нет страны');
    let { rows } = await database.query("SELECT payload FROM outbox WHERE chat_id = $1", [liege.userId]);
    expect(rows.map((r) => r.payload.key)).toEqual(['realm.knight_left']);

    // Снова присягнул — господин отпустил; рыцарю — сообщение.
    const inv2 = await tx((db) => realmService.propose(db, knight.houseId, liege.houseId, 'oath'));
    await tx((db) => realmService.respond(db, liege.houseId, inv2.id, true));
    await database.query('DELETE FROM outbox');
    await bot.sendCallback(l, `rl:rel:${knight.houseId}`);
    expect((await realm.getHouse(database, knight.houseId)).liege_house_id).toBeNull();
    ({ rows } = await database.query("SELECT payload FROM outbox WHERE chat_id = $1", [knight.userId]));
    expect(rows.map((r) => r.payload.key)).toEqual(['realm.knight_released']);

    // Рыцарь с землёй — барон у того же господина: уйти и отпустить нельзя, налог берётся.
    const inv3 = await tx((db) => realmService.propose(db, knight.houseId, liege.houseId, 'oath'));
    await tx((db) => realmService.respond(db, liege.houseId, inv3.id, true));
    await own(outside[3].id, knight.houseId);
    expect(await realm.isKnight(database, knight.houseId)).toBe(false);
    await bot.sendCallback(k, 'rl:o');
    expect(k.out.edits.at(-1).text).toContain('Господин');
    expect(buttons(k.out.edits.at(-1).extra)).not.toContain('rl:leave');
    await expect(tx((db) => realmService.leave(db, knight.houseId))).rejects.toMatchObject({ code: 'not_knight' });
    await expect(tx((db) => realmService.release(db, liege.houseId, knight.houseId))).rejects.toMatchObject({ code: 'not_knight' });
    await bot.sendCallback(l, 'rl:o');
    expect(buttons(l.out.edits.at(-1).extra)).toContain(`rl:tx:${knight.houseId}`);
  });

  test('«Присягнуть роду» — по имени рода, не слайма (замечание владельца 2026-12-12); у рода без имени — по имени первого слайма', async () => {
    const bot = createFakeBot();
    registerRealmHandlers(bot, { database, currentSlime: async () => null });
    const named = await newHouse(); const unnamed = await newHouse(); const asker = await newHouse();
    const { rows: [free] } = await database.query(
      'SELECT id FROM territories WHERE NOT is_starter_zone AND owner_house_id IS NULL ORDER BY id DESC LIMIT 2');
    await own(free.id, named.houseId);
    await database.query('UPDATE houses SET name = $2 WHERE id = $1', [named.houseId, 'Дом Тестовой Слизи']);
    // Поиск: имя рода без учёта регистра и пробелов; имя слайма рода с именем — не находит.
    expect(await realm.houseByLabel(database, '  дом тестовой слизи ')).toBe(named.houseId);
    expect(await realm.houseByLabel(database, named.slime.name)).toBeNull();
    expect(await realm.houseByLabel(database, unnamed.slime.name.toUpperCase())).toBe(unnamed.houseId);
    expect(await realm.houseByLabel(database, 'Нет такого рода')).toBeNull();

    const a = createCtx(asker.userId);
    await bot.sendCallback(a, 'rl:oath');
    expect(a.out.replies.at(-1).text).toBe('🤝 Напиши имя рода, которому хочешь присягнуть:');
    await bot.sendText(a, named.slime.name);
    expect(a.out.replies.at(-1).text).toBe('Род с таким именем не найден.');
    await bot.sendCallback(a, 'rl:oath');
    await bot.sendText(a, 'Дом Тестовой Слизи');
    expect(a.out.replies.map((r) => r.text).join('\n')).toContain('Предложение отправлено');
    const { rows } = await database.query(
      "SELECT 1 FROM realm_invites WHERE vassal_house_id = $1 AND liege_house_id = $2", [asker.houseId, named.houseId]);
    expect(rows).toHaveLength(1);
  });

  test('союз (баг 2026-12-23): «Принять» видит адресат, не предложивший; уведомления — по адресу', async () => {
    const bot = createFakeBot();
    registerRealmHandlers(bot, { database, currentSlime: async () => null });
    const from = await newHouse(); const to = await newHouse();
    const { rows: free } = await database.query(
      'SELECT id FROM territories WHERE NOT is_starter_zone AND owner_house_id IS NULL ORDER BY id DESC LIMIT 2');
    await own(free[0].id, from.houseId);
    await own(free[1].id, to.houseId);
    await database.query('UPDATE houses SET name = $2 WHERE id = $1', [to.houseId, 'Род Адресата']);
    await database.query('DELETE FROM outbox');

    const f = createCtx(from.userId);
    await bot.sendCallback(f, 'rl:al');
    await bot.sendText(f, 'Род Адресата');
    expect(f.out.replies.map((r) => r.text).join('\n')).toContain('Предложение отправлено');
    // Экран предложившего: ни строки «предлагает союз», ни кнопок ответа.
    const fScreen = f.out.replies.at(-1);
    expect(fScreen.text).not.toContain('предлагает союз');
    expect(buttons(fScreen.extra).some((b) => /^rl:[yn]:/.test(b))).toBe(false);
    const { rows: [inv] } = await database.query("SELECT * FROM realm_invites WHERE kind = 'alliance' AND status = 'pending'");
    await expect(tx((db) => realmService.respond(db, from.houseId, Number(inv.id), true))).rejects.toMatchObject({ code: 'not_yours' });
    // Предложение пришло адресату, а не предложившему.
    const offers = (await database.query("SELECT chat_id FROM outbox WHERE payload->>'key' = 'realm.alliance_offer'")).rows;
    expect(offers.map((o) => Number(o.chat_id))).toEqual([to.userId]);

    const t = createCtx(to.userId);
    await bot.sendCallback(t, 'rl:o');
    expect(t.out.edits.at(-1).text).toContain('предлагает союз');
    const yes = buttons(t.out.edits.at(-1).extra).find((b) => b.startsWith('rl:y:'));
    expect(yes).toBe(`rl:y:${inv.id}`);
    await bot.sendCallback(t, yes);
    const { rows: allied } = await database.query(
      'SELECT 1 FROM alliances WHERE (a_house_id = $1 AND b_house_id = $2) OR (a_house_id = $2 AND b_house_id = $1)', [from.houseId, to.houseId]);
    expect(allied).toHaveLength(1);
    // «Союз заключён» — предложившему.
    const made = (await database.query("SELECT chat_id FROM outbox WHERE payload->>'key' = 'realm.alliance_made'")).rows;
    expect(made.map((o) => Number(o.chat_id))).toEqual([from.userId]);
  });

  /** Два рода со своими землями; allied — сразу в союзе. */
  async function pair(allied = true) {
    const x = await newHouse(); const y = await newHouse();
    const { rows: free } = await database.query('SELECT id FROM territories WHERE NOT is_starter_zone AND owner_house_id IS NULL ORDER BY id DESC LIMIT 2');
    await own(free[0].id, x.houseId); await own(free[1].id, y.houseId);
    if (allied) await war.makeAlliance(database, x.houseId, y.houseId);
    return { x, y, lands: free.map((f) => Number(f.id)) };
  }
  const allied = async (x, y) => (await war.alliesOf(database, x.houseId)).map(Number).includes(Number(y.houseId));
  const HOUR = 60 * 60 * 1000;
  const endEvents = async () => (await database.query("SELECT payload, due_at FROM scheduled_events WHERE type = $1 AND status = 'pending' ORDER BY id", [realmService.ALLIANCE_END_EVENT])).rows;

  test('R2: расторжение союза — одной стороной, через 24 ч; второй узнаёт сразу; дважды и без союза — нельзя', async () => {
    await database.query('DELETE FROM scheduled_events');
    const { x, y } = await pair();
    const now = clock.now();
    await tx((db) => realmService.breakAlliance(db, x.houseId, y.houseId, now));
    expect(await allied(x, y)).toBe(true); // 24 часа союз ещё действует
    const told = (await database.query("SELECT chat_id FROM outbox WHERE payload->>'key' = 'realm.alliance_ending'")).rows;
    expect(told.map((o) => Number(o.chat_id))).toEqual([y.userId]);
    await expect(tx((db) => realmService.breakAlliance(db, y.houseId, x.houseId, now))).rejects.toMatchObject({ code: 'already_ending' });
    const z = await newHouse();
    await expect(tx((db) => realmService.breakAlliance(db, x.houseId, z.houseId, now))).rejects.toMatchObject({ code: 'not_allied' });
    const [ev] = await endEvents();
    expect(new Date(ev.due_at).getTime() - now.getTime()).toBe(24 * HOUR);
    expect(await tx((db) => realmService.handleAllianceEnd(db, ev, new Date(now.getTime() + 23 * HOUR)))).toBe('cancelled');
    expect(await tx((db) => realmService.handleAllianceEnd(db, ev, new Date(now.getTime() + 24 * HOUR)))).toBe('done');
    expect(await allied(x, y)).toBe(false);
    const ended = (await database.query("SELECT chat_id FROM outbox WHERE payload->>'key' = 'realm.alliance_ended'")).rows;
    expect(ended.map((o) => Number(o.chat_id)).sort()).toEqual([x.userId, y.userId].sort());
  });

  test('R2: общая война — расторгнуть нельзя, начатое ждёт её конца; новый союз за 24 ч отменяет расторжение', async () => {
    await database.query('DELETE FROM scheduled_events');
    const { x, y, lands } = await pair();
    const foe = await newHouse();
    const now = clock.now();
    const startWar = async () => {
      const { rows: [w] } = await database.query(`INSERT INTO wars (attacker_house_id, defender_house_id, casus, target_territory_id, day, last_presence_at, started_at)
        VALUES ($1, $2, 'title', $3, 1, $4, $4) RETURNING id`, [foe.houseId, x.houseId, lands[0], now]);
      await database.query("INSERT INTO war_participants (war_id, house_id, side, role) VALUES ($1, $2, 'attacker', 'main'), ($1, $3, 'defender', 'main'), ($1, $4, 'defender', 'ally')", [w.id, foe.houseId, x.houseId, y.houseId]);
      return w.id;
    };
    let id = await startWar();
    await expect(tx((db) => realmService.breakAlliance(db, x.houseId, y.houseId, now))).rejects.toMatchObject({ code: 'common_war' });
    await database.query("UPDATE wars SET status = 'ended' WHERE id = $1", [id]);
    await tx((db) => realmService.breakAlliance(db, x.houseId, y.houseId, now));
    id = await startWar();
    const later = new Date(now.getTime() + 24 * HOUR);
    const [ev] = await endEvents();
    await tx((db) => realmService.handleAllianceEnd(db, ev, later));
    expect(await allied(x, y)).toBe(true);
    expect((await endEvents()).length).toBe(2); // перепроверка через час
    await database.query("UPDATE wars SET status = 'ended' WHERE id = $1", [id]);
    // Договорились заново — союз остаётся.
    const inv = await tx((db) => realmService.propose(db, y.houseId, x.houseId, 'alliance'));
    await tx((db) => realmService.respond(db, x.houseId, Number(inv.id), true));
    expect(await tx((db) => realmService.handleAllianceEnd(db, ev, new Date(later.getTime() + HOUR)))).toBe('cancelled');
    expect(await allied(x, y)).toBe(true);
    await expect(tx((db) => realmService.propose(db, x.houseId, y.houseId, 'alliance'))).rejects.toMatchObject({ code: 'already_allied' });
  });

  test('R1, R3: рейтинг → карточка рода → союз из карточки; повтор не шлёт второе письмо; экран союзов и «Расторгнуть»', async () => {
    const bot = createFakeBot();
    registerRealmHandlers(bot, { database, currentSlime: async () => null });
    const { x, y } = await pair(false);
    const { rows: [extra] } = await database.query('SELECT id FROM territories WHERE NOT is_starter_zone AND owner_house_id IS NULL ORDER BY id DESC LIMIT 1');
    await own(extra.id, y.houseId);
    await database.query("UPDATE houses SET name = 'Сырники <1>', realm_name = 'Сырная' WHERE id = $1", [y.houseId]);
    const c = createCtx(x.userId);
    const last = () => c.out.edits.at(-1);

    const r = await politics.ratings(database, x.houseId);
    const at = (list, id) => list.findIndex((h) => (h.rulerId ?? h.id) === Number(id));
    expect(at(r.countries, y.houseId)).toBeLessThan(at(r.countries, x.houseId));
    expect(r.countries.find((k) => k.rulerId === Number(y.houseId))).toMatchObject({ name: 'Сырная', lands: 2, own: false });
    expect(r.houses.find((h) => h.own)).toMatchObject({ id: Number(x.houseId), title: 'barony', lands: 1 });
    await bot.sendCallback(c, 'rl:rt:h');
    expect(last().text).toContain('Твоё место');

    await bot.sendCallback(c, `rl:h:${y.houseId}:rh0`);
    expect(last().text).toContain('род «Сырники &lt;1&gt;»');
    expect(last().text).toContain('🟡');
    expect(last().text).toContain('Земли — 2');
    let kb = buttons(last().extra);
    expect(kb).toEqual(expect.arrayContaining([`rl:p:alliance:${y.houseId}`, `rl:pq:oath:${y.houseId}`, `rl:p:invite:${y.houseId}`, `rl:c:${y.houseId}`]));
    expect(kb.at(-1)).toBe('rl:rt:h:0');

    await bot.sendCallback(c, `rl:p:alliance:${y.houseId}`);
    expect(last().text).toContain('Ждём ответа: союз');
    expect(buttons(last().extra)).not.toContain(`rl:p:alliance:${y.houseId}`);
    await bot.sendCallback(c, `rl:p:alliance:${y.houseId}`);
    expect(c.out.answers.at(-1)).toMatchObject({ show_alert: true });
    expect((await database.query("SELECT 1 FROM outbox WHERE payload->>'key' = 'realm.alliance_offer'")).rows).toHaveLength(1);

    const [inv] = await realmService.pendingFor(database, y.houseId);
    await tx((db) => realmService.respond(db, y.houseId, Number(inv.id), true));
    await bot.sendCallback(c, 'rl:als');
    expect(buttons(last().extra)).toEqual([`rl:h:${y.houseId}:als`, `rl:br:${y.houseId}`, 'rl:al', 'rl:o']);
    await bot.sendCallback(c, `rl:br:${y.houseId}`);
    expect(last().text).toContain('24 ч');
    expect(buttons(last().extra)[0]).toBe(`rl:brok:${y.houseId}`);
    await bot.sendCallback(c, `rl:brok:${y.houseId}`);
    expect(last().text).toContain('расторгается');
    expect(buttons(last().extra)).not.toContain(`rl:br:${y.houseId}`);

    await bot.sendCallback(c, `rl:c:${y.houseId}`);
    expect(last().text).toContain('Страна «Сырная»');
    expect(last().text).toContain('Земель: 2');
    expect(buttons(last().extra)[0]).toBe(`rl:h:${y.houseId}:c${y.houseId}`);

    // Поиск по имени; свой род — без предложений.
    await bot.sendCallback(c, 'rl:f');
    await bot.sendText(c, 'сырники <1>');
    expect(c.out.replies.at(-1).text).toContain('Сырники');
    expect(await politics.houseCard(database, x.houseId, x.houseId)).toMatchObject({ own: true, relation: 'own', offers: [], casus: [] });
    expect(await politics.houseCard(database, x.houseId, 999999)).toBeNull();
    // Безземельный: ни союза, ни приглашения; страны у него нет.
    const poor = await newHouse();
    expect(await politics.houseCard(database, poor.houseId, y.houseId)).toMatchObject({ offers: ['oath'] });
    expect(await politics.countryCard(database, x.houseId, poor.houseId)).toBeNull();
    const p = createCtx(poor.userId);
    await bot.sendCallback(p, 'rl:o');
    expect(buttons(p.out.edits.at(-1).extra)).toEqual(expect.arrayContaining(['rl:rt:c', 'rl:f']));
  });

  test('/admin_ally: мишень со страной предлагает союз; off — снять; идемпотентно; без страны — подсказка; не админу — тишина', async () => {
    const bot = createFakeBot();
    registerAdminHandlers(bot, { database });
    registerRealmHandlers(bot, { database, currentSlime: async () => null });
    const prevAdmins = process.env.ADMIN_IDS;
    const me = await newHouse(); const stranger = await newHouse();
    process.env.ADMIN_IDS = String(me.userId);
    try {
      const c = createCtx(me.userId);
      const send = async (arg) => { c.match = arg; await bot.sendCommand(c, 'admin_ally'); return c.out.replies.at(-1).text; };
      expect(await send('nonsense')).toContain('/admin_ally off');
      expect(await send('')).toContain('/admin_land on');
      const { rows: [free] } = await database.query(
        'SELECT id FROM territories WHERE NOT is_starter_zone AND owner_house_id IS NULL ORDER BY id DESC LIMIT 1');
      await own(free.id, me.houseId);

      expect(await send('')).toContain('предложил союз');
      expect(await send('')).toContain('предложил союз'); // повтор — одно висящее предложение
      const pending = await realmService.pendingFor(database, me.houseId);
      expect(pending).toHaveLength(1);
      const targetId = pending[0].vassal_house_id;
      expect(await realm.hasRealm(database, targetId)).toBe(true);
      await bot.sendCallback(c, 'rl:o');
      const yes = buttons(c.out.edits.at(-1).extra).find((b) => b.startsWith('rl:y:'));
      await bot.sendCallback(c, yes);
      await bot.sendCallback(c, 'rl:o');
      expect(c.out.edits.at(-1).text).toContain('Союзники: 🎯 Мишень');

      expect(await send('off')).toContain('Союза с родом «🎯 Мишень» нет');
      expect((await database.query('SELECT 1 FROM alliances WHERE $1 IN (a_house_id, b_house_id)', [me.houseId])).rows).toHaveLength(0);
      expect(await realmService.pendingFor(database, me.houseId)).toHaveLength(0);
      expect(await send('off')).toContain('нет'); // идемпотентно
      // Теперь админ сам предлагает союз мишени: кнопки ответа у него нет.
      await bot.sendCallback(c, 'rl:al');
      await bot.sendText(c, '🎯 Мишень');
      expect(c.out.replies.map((r) => r.text).join('\n')).toContain('Предложение отправлено');
      expect(buttons(c.out.replies.at(-1).extra).some((b) => /^rl:[yn]:/.test(b))).toBe(false);
      expect(await realmService.pendingFor(database, targetId)).toHaveLength(1);

      const s = createCtx(stranger.userId);
      s.match = '';
      await bot.sendCommand(s, 'admin_ally');
      expect(s.out.replies).toHaveLength(0);
    } finally {
      if (prevAdmins === undefined) delete process.env.ADMIN_IDS; else process.env.ADMIN_IDS = prevAdmins;
    }
  });
});
