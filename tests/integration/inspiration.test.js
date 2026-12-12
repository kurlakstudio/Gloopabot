// Интеграция слоя 5: вдохновение — пробное, активация, конец срока, покупка за Stars, возврат,
// новый слайм (техдизайн слоя 5). Нужна DATABASE_URL_TEST (все таблицы в ней очищаются!).

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createInspirationService, END_EVENT, WARN_EVENT } = require('../../src/services/inspirationService');
const { createMovementService } = require('../../src/services/movementService');
const { createActivityService } = require('../../src/services/activityService');
const { createCombatService } = require('../../src/services/combatService');
const { createAfkService } = require('../../src/services/afkService');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerInspirationHandlers } = require('../../src/handlers/inspiration-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const repo = require('../../src/repositories/inspiration');
const players = require('../../src/repositories/players');
const world = require('../../src/repositories/world');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const DAY = 24 * 60 * 60 * 1000;
const USER = 5001;

describeDb('слой 5: вдохновение (PostgreSQL)', () => {
  let clock;
  let inspiration;
  let house;
  let slime;
  const prevMode = process.env.INSPIRATION_MODE;
  const prevAdmins = process.env.ADMIN_IDS;

  async function pending(slimeId) {
    const { rows } = await database.query(
      `SELECT type, due_at FROM scheduled_events WHERE type IN ($1, $2) AND status = 'pending'
         AND (payload->>'slimeId')::int = $3 ORDER BY due_at`,
      [END_EVENT, WARN_EVENT, slimeId]
    );
    return rows;
  }

  async function outboxKeys() {
    const { rows } = await database.query("SELECT payload->>'key' AS key FROM outbox ORDER BY id");
    return rows.map((r) => r.key);
  }

  const reload = () => players.getSlime(database, slime.id);
  const stock = () => repo.listStock(database, house.id);

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    delete process.env.INSPIRATION_MODE;
    process.env.ADMIN_IDS = '777';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, world_firsts, payments,
      inspiration_activations, slimes, houses, scheduled_events, cells, territories, districts, regions, biomes
      RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    ({ house, slime } = await ensurePlayer(database, { userId: USER, firstName: 'Тест', language: 'ru' }));
  });

  afterAll(async () => {
    if (prevMode !== undefined) process.env.INSPIRATION_MODE = prevMode;
    if (prevAdmins !== undefined) process.env.ADMIN_IDS = prevAdmins; else delete process.env.ADMIN_IDS;
    await database.close();
  });

  beforeEach(async () => {
    clock = createFakeClock(new Date());
    inspiration = createInspirationService({ database, clock });
    await database.query('DELETE FROM outbox');
  });

  test('пробное: первому слайму 7 дней, один раз; напоминание за сутки', async () => {
    const s = await reload();
    expect(s.inspiration_source).toBe('trial');
    expect(Math.round((new Date(s.inspired_until) - Date.now()) / DAY)).toBe(7);
    expect((await players.getUser(database, USER)).trial_used_at).not.toBeNull();
    const ev = await pending(slime.id);
    expect(ev.map((e) => e.type)).toEqual([WARN_EVENT, END_EVENT]);
    expect(new Date(ev[1].due_at) - new Date(ev[0].due_at)).toBe(DAY);
    expect(await database.transaction((db) => inspiration.grantTrial(db, USER, s))).toBeNull();
  });

  test('активация: нет предмета — ошибка; есть — срок добавляется к концу, источник «предмет»', async () => {
    await expect(inspiration.activate(USER, slime.id, 'inspiration_7d')).rejects.toMatchObject({ code: 'no_item' });
    const before = await reload();
    await inspiration.give(USER, 'inspiration_7d', 2);
    const until = await inspiration.activate(USER, slime.id, 'inspiration_7d');
    expect(until.getTime()).toBe(new Date(before.inspired_until).getTime() + 7 * DAY);
    const s = await reload();
    expect(s.inspiration_source).toBe('item');
    expect(await stock()).toEqual([{ type_key: 'inspiration_7d', quantity: 1 }]);
    const ev = await pending(slime.id);
    expect(ev).toHaveLength(2); // старые события срока отменены
    expect(new Date(ev[1].due_at).getTime()).toBe(until.getTime());
  });

  test('конец срока: автопродление берёт самый долгий предмет; без запаса — АФК выключается', async () => {
    await inspiration.give(USER, 'inspiration_1d', 1);
    await inspiration.give(USER, 'inspiration_30d', 1);
    await database.query('UPDATE slimes SET inspired_until = $2, afk = true WHERE id = $1', [slime.id, new Date(clock.now().getTime() - 1000)]);
    expect(await database.transaction((db) => inspiration.handleEndEvent(db, { payload: { slimeId: slime.id } }))).toBe('renewed');
    expect(Math.round((new Date((await reload()).inspired_until) - clock.now()) / DAY)).toBe(30);
    expect((await stock()).map((x) => x.type_key)).toEqual(['inspiration_1d', 'inspiration_7d']);

    // Напоминание не приходит, если продлит само; без запаса — приходит.
    expect(await database.transaction((db) => inspiration.handleWarnEvent(db, { payload: { slimeId: slime.id } }))).toBe('auto');
    await repo.setAutoRenew(database, slime.id, false);
    expect(await database.transaction((db) => inspiration.handleWarnEvent(db, { payload: { slimeId: slime.id } }))).toBe('warned');

    await database.query('UPDATE slimes SET inspired_until = $2 WHERE id = $1', [slime.id, new Date(clock.now().getTime() - 1000)]);
    expect(await database.transaction((db) => inspiration.handleEndEvent(db, { payload: { slimeId: slime.id } }))).toBe('ended');
    expect((await reload()).afk).toBe(false);
    expect(await outboxKeys()).toEqual(['inspiration.renewed', 'inspiration.warn', 'inspiration.ended']);
    await repo.setAutoRenew(database, slime.id, true);
  });

  test('покупка: повтор апдейта не выдаёт второй раз; возврат — только неактивированного', async () => {
    const pay = { userId: USER, typeKey: 'inspiration_30d', amount: 250, currency: 'XTR', chargeId: 'ch-1' };
    expect(await inspiration.grantPurchase(pay)).toBe(true);
    expect(await inspiration.grantPurchase(pay)).toBe(false);
    expect((await stock()).find((x) => x.type_key === 'inspiration_30d').quantity).toBe(1);

    const refundFn = jest.fn();
    expect(await inspiration.refund('ch-1', USER, refundFn)).toMatchObject({ ok: true });
    expect(refundFn).toHaveBeenCalledTimes(1);
    expect((await stock()).find((x) => x.type_key === 'inspiration_30d')).toBeUndefined();
    expect(await inspiration.refund('ch-1', USER, refundFn)).toMatchObject({ ok: false, reason: 'already' });

    await inspiration.grantPurchase({ ...pay, chargeId: 'ch-2' });
    await inspiration.activate(USER, slime.id, 'inspiration_30d');
    expect(await inspiration.refund('ch-2', USER, refundFn)).toMatchObject({ ok: false, reason: 'activated' });
    // Ошибка Telegram API — предмет не снимается.
    await inspiration.grantPurchase({ ...pay, chargeId: 'ch-3' });
    await expect(inspiration.refund('ch-3', USER, () => { throw new Error('api'); })).rejects.toThrow('api');
    expect((await stock()).find((x) => x.type_key === 'inspiration_30d').quantity).toBe(1);
    const { rows } = await database.query('SELECT telegram_charge_id, status FROM payments ORDER BY id');
    expect(rows.map((r) => r.status)).toEqual(['refunded', 'paid', 'paid']);
  });

  test('бот: экран, покупка Stars, /refund, новый слайм по порогу', async () => {
    const bot = createFakeBot();
    const deps = { database, clock };
    const movement = createMovementService(deps);
    const activity = createActivityService(deps);
    const combat = createCombatService(deps);
    createAfkService({ ...deps, movement, activity, combat });
    const screen = registerSlimeHandlers(bot, { database, movement, activity });
    registerInspirationHandlers(bot, { database, inspiration, ...screen });
    const ctx = createCtx(USER);

    await bot.sendCallback(ctx, 'i:open');
    const scr = ctx.out.edits[0];
    expect(scr.text).toContain('Запас рода');
    expect(buttons(scr.extra)).toEqual(expect.arrayContaining(['i:act:inspiration_30d', 'i:auto', 'i:buy']));

    await bot.sendCallback(ctx, 'i:buy');
    await bot.sendCallback(ctx, 'i:inv:inspiration_7d');
    expect(ctx.out.invoices[0].slice(3, 5)).toEqual(['insp:inspiration_7d', 'XTR']);
    expect(ctx.out.invoices[0][5]).toEqual([expect.objectContaining({ amount: 75 })]);

    ctx.preCheckoutQuery = { from: { id: USER }, invoice_payload: 'insp:inspiration_7d', currency: 'XTR', total_amount: 75 };
    await bot.sendUpdate(ctx, 'pre_checkout_query');
    expect(ctx.out.preCheckout.ok).toBe(true);
    ctx.preCheckoutQuery.total_amount = 1;
    await bot.sendUpdate(ctx, 'pre_checkout_query');
    expect(ctx.out.preCheckout.ok).toBe(false);

    ctx.message = { successful_payment: { invoice_payload: 'insp:inspiration_7d', total_amount: 75, currency: 'XTR', telegram_payment_charge_id: 'ch-bot' } };
    await bot.sendUpdate(ctx, 'message:successful_payment');
    await bot.sendUpdate(ctx, 'message:successful_payment');
    expect(ctx.out.replies.filter((r) => r.text.includes('в запасе рода'))).toHaveLength(1);

    // /refund: не-админу — тишина; админу — возврат и сообщение игроку.
    const stranger = createCtx(USER);
    await bot.sendCommand(stranger, 'refund', `/refund ch-bot ${USER}`);
    expect(stranger.out.replies).toHaveLength(0);
    const admin = createCtx(777);
    await bot.sendCommand(admin, 'refund', `/refund ch-bot ${USER}`);
    expect(admin.out.refunds).toEqual([[USER, 'ch-bot']]);
    expect(admin.out.sent[0].chatId).toBe(USER);

    // Новый слайм: порог не выполнен — алерт; 3 освоения и вдохновение из предмета — рождается.
    await bot.sendCallback(ctx, 's:new');
    expect(ctx.out.answers.pop()).toMatchObject({ show_alert: true });
    for (const skill of ['foraging', 'cooking', 'woodcutting']) {
      await database.query('INSERT INTO slime_skills (slime_id, skill, practice, mastered_at) VALUES ($1, $2, 20, now()) ON CONFLICT DO NOTHING', [slime.id, skill]);
    }
    await bot.sendCallback(ctx, 's:list');
    const list = ctx.out.edits[ctx.out.edits.length - 1].text;
    expect(list).toContain('Условия выполнены');
    // У каждого слайма — где он и чем занят.
    expect(list).toMatch(/📍 .+ › .+ · .+ \(-?\d+, -?\d+\)/);
    expect(list).toContain('Стоит на месте');
    await bot.sendCallback(ctx, 's:new');
    expect(ctx.out.replies.some((r) => r.text.includes('новый слайм'))).toBe(true);
    const slimes = await players.listSlimesOfHouse(database, house.id);
    expect(slimes.map((s) => s.ordinal)).toEqual([1, 2]);
    expect((await players.getUser(database, USER)).selected_slime_id).toBe(slimes[1].id);
    expect(slimes[1].inspired_until).toBeNull(); // второму пробного нет

    // Третьего нельзя: у второго нет вдохновения из предмета.
    await bot.sendCallback(ctx, 's:new');
    expect(ctx.out.answers.pop()).toMatchObject({ show_alert: true });
    await bot.sendCallback(ctx, `s:sel:${slime.id}`);
    expect((await players.getUser(database, USER)).selected_slime_id).toBe(slime.id);

    // Значок слайма (GDD §8.3): эмодзи из набора — в списке и на экране слайма; можно убрать.
    const { SLIME_EMOJI, SLIME_EMOJI_ROWS } = require('../../src/constants/slimes');
    expect(new Set(SLIME_EMOJI).size).toBe(SLIME_EMOJI.length); // без повторов
    expect(SLIME_EMOJI_ROWS.every((r) => r.length === SLIME_EMOJI_ROWS[0].length)).toBe(true); // ряд — тема
    await bot.sendCallback(ctx, `s:em:${slime.id}`);
    const picker = ctx.out.edits.at(-1);
    expect(picker.text).toContain('Значок для');
    expect(buttons(picker.extra)).toEqual(expect.arrayContaining([`s:es:${slime.id}:0`, `s:es:${slime.id}:-1`]));
    // Пчела (ряд «звери», 2026-12-11) — в выборе и ставится.
    const bee = SLIME_EMOJI.indexOf('🐝');
    expect(picker.extra.reply_markup.inline_keyboard.flat().some((b) => b.text === '🐝')).toBe(true);
    await bot.sendCallback(ctx, `s:es:${slime.id}:${bee}`);
    expect((await players.getSlime(database, slime.id)).emoji).toBe('🐝');
    // Второй набор — отдельной страницей (не больше 100 кнопок): волк там, на первой его нет.
    await bot.sendCallback(ctx, `s:em:${slime.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain(`s:em:${slime.id}:1`);
    expect(ctx.out.edits.at(-1).extra.reply_markup.inline_keyboard.flat().some((b) => b.text === '🐺')).toBe(false);
    expect(buttons(ctx.out.edits.at(-1).extra).length).toBeLessThan(100);
    await bot.sendCallback(ctx, `s:em:${slime.id}:1`);
    const second = ctx.out.edits.at(-1);
    expect(second.extra.reply_markup.inline_keyboard.flat().some((b) => b.text === '🐺')).toBe(true);
    expect(buttons(second.extra)).toContain(`s:em:${slime.id}:0`);
    expect(buttons(second.extra).length).toBeLessThan(100);
    const wolf = SLIME_EMOJI.indexOf('🐺');
    await bot.sendCallback(ctx, `s:es:${slime.id}:${wolf}`);
    expect((await players.getSlime(database, slime.id)).emoji).toBe('🐺');
    await bot.sendCallback(ctx, `s:em:${slime.id}`);
    const fox = SLIME_EMOJI.indexOf('🏹');
    await bot.sendCallback(ctx, `s:es:${slime.id}:${fox}`);
    expect((await players.getSlime(database, slime.id)).emoji).toBe('🏹');
    const withBadge = ctx.out.edits.at(-1);
    expect(withBadge.text).toContain(`🏹 <b>${slime.name}</b>`);
    expect(withBadge.extra.reply_markup.inline_keyboard.flat().some((b) => b.text.includes(`🏹 ${slime.name}`))).toBe(true);
    await bot.sendCallback(ctx, 'm:slime');
    expect(ctx.out.edits.at(-1).text).toContain(`🏹 ${slime.name}`);
    // Чужой слайм и несуществующий значок — нельзя.
    const other = await ensurePlayer(database, { userId: USER + 777, firstName: 'O', language: 'ru' });
    await bot.sendCallback(ctx, `s:es:${other.slime.id}:${fox}`);
    expect((await players.getSlime(database, other.slime.id)).emoji).toBeNull();
    await bot.sendCallback(ctx, `s:es:${slime.id}:999`);
    expect((await players.getSlime(database, slime.id)).emoji).toBe('🏹');
    await bot.sendCallback(ctx, `s:es:${slime.id}:-1`);
    expect((await players.getSlime(database, slime.id)).emoji).toBeNull();

    // В списке — постройки на клетке слайма и чьи они.
    const land = require('../../src/repositories/land');
    const world = require('../../src/repositories/world');
    const me = await players.getSlime(database, slime.id);
    const cell = await world.getCellInfo(database, me.q, me.r);
    const manor = await land.createBuilding(database, { territoryId: cell.territory_id, q: me.q, r: me.r, kind: 'manor', houseId: house.id });
    const hut = await land.createBuilding(database, { territoryId: cell.territory_id, q: me.q, r: me.r, kind: 'hut', houseId: other.house.id });
    await database.query("UPDATE houses SET name = 'Чужаки' WHERE id = $1", [other.house.id]);
    await bot.sendCallback(ctx, 's:list');
    const withBuildings = ctx.out.edits.at(-1).text;
    expect(withBuildings).toContain('🏠 Здесь: Усадьба — стройка (твой род), Шалаш — стройка (Чужаки)');
    // На экране карты — та же строка под ландшафтом.
    await bot.sendCallback(ctx, 'm:map');
    const mapScreen = ctx.out.edits.at(-1) || ctx.out.replies.at(-1);
    expect(mapScreen.text).toContain('🏠 Здесь: Усадьба — стройка (твой род), Шалаш — стройка (Чужаки)');
    await database.query('DELETE FROM buildings WHERE id = ANY($1::bigint[])', [[manor.id, hut.id]]);
  });

  test('АФК без вдохновения не включается', async () => {
    const deps = { database, clock };
    const movement = createMovementService(deps);
    const activity = createActivityService(deps);
    const combat = createCombatService(deps);
    const afk = createAfkService({ ...deps, movement, activity, combat });
    await database.query('UPDATE slimes SET inspired_until = $2, afk = false WHERE id = $1', [slime.id, new Date(clock.now().getTime() - 1000)]);
    await expect(afk.setAfk(slime.id, true)).rejects.toMatchObject({ code: 'no_inspiration' });
  });

  test('род из 20 слаймов (предел теста, GDD §3.1, §8.3): список страницами по 8, в шапке окно из 10 и «Ещё», новых нет', async () => {
    const { NEXT_SLIME } = require('../../src/constants/inspiration');
    const { SLIMES_PAGE, SWITCHER_MAX } = require('../../src/constants/slimes');
    const big = 5099;
    const { slime: first, house: h } = await ensurePlayer(database, { userId: big, firstName: 'Б', language: 'ru' });
    for (let i = 2; i <= NEXT_SLIME.maxSlimes; i++) await players.createSlime(database, { houseId: h.id, name: `Слайм ${i}`, q: first.q, r: first.r });
    for (const skill of ['foraging', 'cooking', 'woodcutting']) {
      const last = (await players.listSlimesOfHouse(database, h.id)).at(-1);
      await database.query('INSERT INTO slime_skills (slime_id, skill, practice, mastered_at) VALUES ($1, $2, 20, now()) ON CONFLICT DO NOTHING', [last.id, skill]);
    }
    const bot = createFakeBot();
    const movement = createMovementService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement, activity: createActivityService({ database, clock }) });
    registerInspirationHandlers(bot, { database, inspiration, ...screen });
    const ctx = createCtx(big);
    await bot.sendCallback(ctx, 's:list');
    let text = ctx.out.edits.at(-1).text;
    expect(text).toContain(`Слаймов в роду: ${NEXT_SLIME.maxSlimes} из ${NEXT_SLIME.maxSlimes}`);
    expect(text).toContain('страница 1 из 3');
    expect(text).toContain('предел на время теста');
    expect(text.length).toBeLessThanOrEqual(4096);
    expect((text.match(/🟢 |🔸 /g) || []).length).toBe(SLIMES_PAGE); // на странице — 8 слаймов
    let b = buttons(ctx.out.edits.at(-1).extra);
    expect(b).toContain('s:list:1');
    expect(b).not.toContain('s:list:0');
    expect(b).not.toContain('s:new');
    await bot.sendCallback(ctx, 's:list:2');
    text = ctx.out.edits.at(-1).text;
    expect(text).toContain('страница 3 из 3');
    expect(text).toContain('Слайм 20');
    b = buttons(ctx.out.edits.at(-1).extra);
    expect(b).toContain('s:list:1');
    expect(b).not.toContain('s:list:3');
    // Новый слайм — нельзя, даже с порогом.
    await bot.sendCallback(ctx, 's:new');
    expect(ctx.out.answers.pop()).toMatchObject({ show_alert: true, text: expect.stringContaining('предел') });
    expect(await players.listSlimesOfHouse(database, h.id)).toHaveLength(NEXT_SLIME.maxSlimes);
    // Шапка экрана: все 20 слаймов по 5 в ряд, без «Ещё»; всего кнопок < 100.
    await bot.sendCallback(ctx, 'm:slime');
    const main = ctx.out.edits.at(-1);
    const sw = buttons(main.extra).filter((d) => d.startsWith('m:slime@'));
    expect(sw).toHaveLength(NEXT_SLIME.maxSlimes);
    expect(SWITCHER_MAX).toBe(NEXT_SLIME.maxSlimes);
    expect(main.extra.reply_markup.inline_keyboard.filter((row) => row.every((b) => b.callback_data.startsWith('m:slime@')))).toHaveLength(4);
    expect(main.extra.reply_markup.inline_keyboard.flat().some((b) => b.text.includes('Ещё'))).toBe(false); // «🔁 Ещё» не нужна — показаны все
    expect(main.extra.reply_markup.inline_keyboard.every((row) => row.length > 0)).toBe(true); // пустых рядов нет
    expect(buttons(main.extra).length).toBeLessThan(100);
  });
});
