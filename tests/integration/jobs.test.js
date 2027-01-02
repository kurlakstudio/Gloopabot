// Работа и наём, слой 1 (GDD §3.14.1): вакансия, заявка, наём, увольнение, экраны. Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
const { createScheduler } = require('../../src/worker/scheduler');
const { createCombatService } = require('../../src/services/combatService');
const { createAfkService } = require('../../src/services/afkService');
const { createDigestService } = require('../../src/services/digestService');
const { BACKGROUND_NOOP } = require('../utils/background-events');
const houseService = require('../../src/services/houseService');
const items = require('../../src/repositories/items');
const { OVERWORK } = require('../../src/constants/needs');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { registerBuildingHandlers } = require('../../src/handlers/building-handlers');
const { registerJobHandlers } = require('../../src/handlers/job-handlers');
const { ensurePlayer } = require('../../src/services/playerService');
const jobService = require('../../src/services/jobService');
const jobsRepo = require('../../src/repositories/jobs');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const world = require('../../src/repositories/world');
const { JOB_POSTS, JOBS } = require('../../src/constants/jobs');
const { NEUTRAL_TIME } = require('../utils/world-time');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const HOUR = 60 * 60 * 1000;

describeDb('работа и наём (PostgreSQL)', () => {
  let cells; // клетки ничьих территорий — у каждой постройки своя
  const prevMode = process.env.INSPIRATION_MODE;
  let bot;
  let nextUser = 31000;
  const tx = (fn) => database.transaction(fn);

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    delete process.env.INSPIRATION_MODE; // вдохновение — по сроку, а не «всегда» тестового режима
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, slime_perks, outbox, journal_entries, buildings, slimes, houses,
      scheduled_events, cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    const { rows } = await database.query(`SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone AND c.terrain IN ('field', 'meadow') ORDER BY c.territory_id, c.q, c.r LIMIT 20`);
    cells = rows;
    const clock = createFakeClock(NEUTRAL_TIME);
    bot = createFakeBot();
    const activity = createActivityService({ database, clock });
    const screen = registerSlimeHandlers(bot, { database, movement: createMovementService({ database, clock }), activity });
    registerBuildingHandlers(bot, { database, activity, ...screen });
    registerJobHandlers(bot, { database, ...screen });
  });

  afterAll(async () => {
    if (prevMode !== undefined) process.env.INSPIRATION_MODE = prevMode;
    await database.close();
  });

  /** Слайм нового рода на клетке, с вдохновением на сутки. */
  async function newSlime(cell, { inspired = true } = {}) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    await database.query('UPDATE slimes SET q = $2, r = $3, inspired_until = $4 WHERE id = $1',
      [slime.id, cell.q, cell.r, inspired ? new Date(Date.now() + 24 * HOUR) : null]);
    return { ...(await players.getSlime(database, slime.id)), userId: nextUser };
  }
  async function building(owner, kind, cell) {
    const b = await land.createBuilding(database, { territoryId: cell.territory_id, q: cell.q, r: cell.r, kind, houseId: owner.house_id });
    await land.setStatus(database, b.id, 'active', { completedAt: new Date(), durability: 300 });
    return land.getBuilding(database, b.id);
  }
  const outbox = async (chatId) => (await database.query('SELECT payload FROM outbox WHERE chat_id = $1 ORDER BY id', [chatId])).rows.map((r) => r.payload);
  const skill = (s, name, practice) => database.query(
    'INSERT INTO slime_skills (slime_id, skill, practice) VALUES ($1, $2, $3) ON CONFLICT (slime_id, skill) DO UPDATE SET practice = $3', [s.id, name, practice]
  );

  test('должность у каждой постройки, кроме шалаша и улучшений; числа — из констант', () => {
    expect(jobService.postOf({ kind: 'hut' })).toBeNull();
    expect(jobService.postOf({ kind: 'town_hall_town', upgrade_of: 1 })).toBeNull();
    expect(jobService.postOf({ kind: 'smithy' })).toMatchObject({ post: 'smith', skill: 'smithing', minPractice: 0, process: true });
    expect(jobService.postOf({ kind: 'library' })).toMatchObject({ perk: 'literacy' });
    expect(JOBS.quotaMinutes / JOBS.dayHours / 60).toBe(0.5); // норма — половина времени
    expect(Object.keys(JOB_POSTS)).not.toContain('hut');
  });

  test('вакансия → заявка чужого → «Нанять»: нанят, прочие заявки отклонены, сообщения обоим', async () => {
    const owner = await newSlime(cells[0]);
    const smithy = await building(owner, 'smithy', cells[0]);
    const job = await tx((db) => jobService.openVacancy(db, owner, smithy.id));
    expect(job).toMatchObject({ post: 'smith', min_practice: 0, salary_amount: 0, slime_id: null });
    await expect(tx((db) => jobService.openVacancy(db, owner, smithy.id))).rejects.toMatchObject({ code: 'exists' });
    await database.query('UPDATE jobs SET min_practice = 25 WHERE id = $1', [job.id]);
    await tx((db) => jobService.cycleTerm(db, owner, job.id, 'salary'));
    expect((await jobsRepo.getJob(database, job.id)).salary_amount).toBe(1);

    const a = await newSlime(cells[0]);
    const b = await newSlime(cells[0]);
    const noInsp = await newSlime(cells[0], { inspired: false });
    const far = await newSlime(cells[1]);
    // Требования: навык, вдохновение, клетка, свой род.
    await expect(tx((db) => jobService.apply(db, a, job.id))).rejects.toMatchObject({ code: 'skill', details: { min: 25 } });
    await skill(a, 'smithing', 30);
    await skill(b, 'smithing', 40);
    await skill(noInsp, 'smithing', 40);
    await skill(far, 'smithing', 40);
    await expect(tx((db) => jobService.apply(db, noInsp, job.id))).rejects.toMatchObject({ code: 'no_inspiration' });
    await expect(tx((db) => jobService.apply(db, far, job.id))).rejects.toMatchObject({ code: 'not_here' });
    await expect(tx((db) => jobService.apply(db, owner, job.id))).rejects.toMatchObject({ code: 'own_house' });

    const appA = await tx((db) => jobService.apply(db, a, job.id));
    await expect(tx((db) => jobService.apply(db, a, job.id))).rejects.toMatchObject({ code: 'applied' });
    await tx((db) => jobService.apply(db, b, job.id));
    const toOwner = await outbox(owner.userId);
    expect(toOwner).toHaveLength(2);
    expect(toOwner[0]).toMatchObject({
      key: 'job.application_new', params: { practice: 30 }, keys: { post: 'job.post_smith', building: 'building.smithy', skill: 'skill.smithing' },
      buttons: [{ data: `j:ok:${appA.id}` }, { data: expect.stringMatching(/^j:no:/) }]
    });
    expect(toOwner[0].slimeId).toBeUndefined(); // кнопки хозяина — без метки чужого слайма

    // Хозяин жмёт «Нанять» прямо в сообщении.
    const ctx = createCtx(owner.userId);
    await bot.sendCallback(ctx, `j:ok:${appA.id}`);
    expect(ctx.out.answers[0]).toContain('нанят');
    expect((await jobsRepo.getJob(database, job.id)).slime_id).toBe(String(a.id));
    expect(ctx.out.edits.at(-1).text).toContain('Работник: <b>');
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain(`j:fire:${job.id}`);
    expect((await outbox(a.userId)).map((p) => p.key)).toEqual(['job.hired']);
    expect((await outbox(b.userId)).map((p) => p.key)).toEqual(['job.rejected']);
    await expect(tx((db) => jobService.apply(db, b, job.id))).rejects.toMatchObject({ code: 'not_vacant' });

    // Экран слайма: строка работы и «Уволиться»; уволился — хозяину сообщение, место свободно.
    const wctx = createCtx(a.userId);
    await bot.sendCallback(wctx, 'm:slime');
    const scr = wctx.out.edits.at(-1) || wctx.out.replies.at(-1);
    expect(scr.text).toContain('💼 Работа: Кузнец · Кузница');
    expect(scr.text).toContain('норма 0/12 ч');
    expect(buttons(scr.extra)).toEqual(expect.arrayContaining([`j:o:${smithy.id}`, 'j:quit']));
    const quitFeed = jest.spyOn(require('../../src/services/worldFeedService'), 'onQuit');
    await bot.sendCallback(wctx, 'j:quit');
    // Летопись (GDD §8.2.3): кто ушёл, от кого и из какого здания.
    expect(quitFeed.mock.calls.map(([, s, b, post]) => [String(s.id), Number(b.house_id), b.kind, post])).toEqual([[String(a.id), Number(owner.house_id), 'smithy', 'smith']]);
    quitFeed.mockRestore();
    expect((await jobsRepo.getJob(database, job.id)).slime_id).toBeNull();
    expect((await outbox(owner.userId)).at(-1)).toMatchObject({ key: 'job.quit' });
  });

  test('заявитель и работник — с родом и страной (GDD §3.14.1): сообщение, список заявок, строка «Работник», сайт', async () => {
    const { renderMessage } = require('../../src/worker/sender');
    const { buildingModel } = require('../../src/views/houseView');
    const owner = await newSlime(cells[16]);
    const smithy = await building(owner, 'smithy', cells[16]);
    const job = await tx((db) => jobService.openVacancy(db, owner, smithy.id));
    // Вассал страны «Желейное королевство» (название — у правителя) и безфамильный без страны.
    const ruler = await newSlime(cells[17]);
    await database.query("UPDATE houses SET realm_name = 'Желейное королевство' WHERE id = $1", [ruler.house_id]);
    const a = await newSlime(cells[16]);
    await database.query("UPDATE houses SET name = 'Тестовые', liege_house_id = $2 WHERE id = $1", [a.house_id, ruler.house_id]);
    const b = await newSlime(cells[16]);
    await skill(a, 'smithing', 30);
    await skill(b, 'smithing', 30);
    const appA = await tx((db) => jobService.apply(db, a, job.id));
    const appB = await tx((db) => jobService.apply(db, b, job.id));
    const [msgA, msgB] = await outbox(owner.userId);
    expect(msgA.params).toMatchObject({ house: 'Тестовые', realm: { key: 'job.realm_part', params: { realm: 'Желейное королевство' } } });
    expect(renderMessage(msgA, 'ru')).toContain(`${a.name} (род Тестовые, страна «Желейное королевство») хочет работать`);
    expect(renderMessage(msgA, 'en')).toContain(`${a.name} (house Тестовые, realm “Желейное королевство”) wants to work`);
    expect(msgB.params).toMatchObject({ house: { key: 'common.house_nameless' }, realm: '' });
    expect(renderMessage(msgB, 'ru')).toContain(`${b.name} (род безфамильный) хочет работать`);

    // Экран вакансии: список заявок.
    const ctx = createCtx(owner.userId);
    await bot.sendCallback(ctx, `j:o:${smithy.id}`);
    const screenText = ctx.out.edits.at(-1).text;
    expect(screenText).toContain(`• ${a.name} (род Тестовые, страна «Желейное королевство») — навык 30`);
    expect(screenText).toContain(`• ${b.name} (род безфамильный) — навык 30`);
    // Сайт: страна заявителя.
    let site = await buildingModel(database, owner, smithy.id);
    expect(site.jobPost.job.applications).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: Number(appA.id), houseName: 'Тестовые', realmName: 'Желейное королевство' }),
      expect.objectContaining({ id: Number(appB.id), houseName: null, realmName: null })
    ]));

    // Нанят — строка «Работник» с родом и страной, на сайте — тоже.
    await bot.sendCallback(ctx, `j:ok:${appA.id}`);
    expect(ctx.out.edits.at(-1).text).toContain(`Работник: <b>${a.name}</b> (род Тестовые, страна «Желейное королевство»)`);
    site = await buildingModel(database, owner, smithy.id);
    expect(site.jobPost.job).toMatchObject({ workerName: a.name, workerHouse: 'Тестовые', workerRealm: 'Желейное королевство' });
  });

  test('свой — сразу, без заявки; уволить; постройка в запустении — должность закрыта, работнику сообщение', async () => {
    const owner = await newSlime(cells[2]);
    const farm = await building(owner, 'farm', cells[2]);
    const job = await tx((db) => jobService.openVacancy(db, owner, farm.id));
    // Второй слайм того же рода.
    const { rows: [mine] } = await database.query(
      `INSERT INTO slimes (house_id, name, q, r, ordinal, inspired_until) SELECT house_id, 'Батрак', q, r, 2, $2 FROM slimes WHERE id = $1 RETURNING id`,
      [owner.id, new Date(Date.now() + HOUR)]
    );
    const ctx = createCtx(owner.userId);
    await bot.sendCallback(ctx, `j:own:${job.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain(`j:ho:${job.id}:${mine.id}`);
    await bot.sendCallback(ctx, `j:ho:${job.id}:${mine.id}`);
    expect((await jobsRepo.getJob(database, job.id)).slime_id).toBe(String(mine.id));
    await bot.sendCallback(ctx, `j:fire:${job.id}`);
    expect((await jobsRepo.getJob(database, job.id)).slime_id).toBeNull();
    expect(await outbox(owner.userId)).toEqual([]); // свой род — без сообщений самому себе

    // Чужой работник, потом запустение постройки: должность закрыта, ему — одно сообщение.
    const w = await newSlime(cells[2]);
    await tx((db) => jobService.apply(db, w, job.id));
    const [app] = await jobsRepo.pendingApplications(database, job.id, new Date(0));
    await tx((db) => jobService.decide(db, owner, app.id, true));
    await land.setStatus(database, farm.id, 'neglected');
    expect(await jobService.jobOf(database, w.id)).toBeNull();
    expect(await jobsRepo.getJob(database, job.id)).toBeNull();
    expect((await outbox(w.userId)).map((p) => p.key)).toEqual(['job.hired', 'job.closed']);
  });

  test('заявка живёт сутки: просроченную не принять, можно подать новую', async () => {
    const owner = await newSlime(cells[0]);
    const store = await building(owner, 'storage', cells[3]);
    const job = await tx((db) => jobService.openVacancy(db, owner, store.id));
    const s = await newSlime(cells[3]);
    const app = await tx((db) => jobService.apply(db, s, job.id));
    const later = new Date(Date.now() + (JOBS.applicationHours + 1) * HOUR);
    await expect(tx((db) => jobService.decide(db, owner, app.id, true, later))).rejects.toMatchObject({ code: 'no_application' });
    await database.query('UPDATE slimes SET inspired_until = $2 WHERE id = $1', [s.id, new Date(later.getTime() + HOUR)]);
    const fresh = { ...(await players.getSlime(database, s.id)) };
    const again = await tx((db) => jobService.apply(db, fresh, job.id, later));
    expect(Number(again.id)).not.toBe(Number(app.id));
    expect((await jobsRepo.getApplication(database, app.id)).status).toBe('expired');
  });

  test('экран постройки: кнопка «💼 Работник»; у шалаша — нет; чужой на клетке видит «Подать заявку»', async () => {
    const owner = await newSlime(cells[4]);
    const tavern = await building(owner, 'tavern', cells[4]);
    const hut = await building(owner, 'hut', cells[4]);
    const ctx = createCtx(owner.userId);
    await bot.sendCallback(ctx, `h:bd:${tavern.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain(`j:o:${tavern.id}`);
    await bot.sendCallback(ctx, `h:bd:${hut.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra).some((d) => d.startsWith('j:o:'))).toBe(false);
    await bot.sendCallback(ctx, `j:o:${tavern.id}`);
    expect(buttons(ctx.out.edits.at(-1).extra)).toContain(`j:new:${tavern.id}`);
    await bot.sendCallback(ctx, `j:new:${tavern.id}`);
    const job = await jobsRepo.jobOfBuilding(database, tavern.id);
    expect(buttons(ctx.out.edits.at(-1).extra)).toEqual(expect.arrayContaining([`j:mp:${job.id}`, `j:sa:${job.id}`, `j:own:${job.id}`, `j:x:${job.id}`]));
    const other = await newSlime(cells[4]);
    const octx = createCtx(other.userId);
    await bot.sendCallback(octx, `j:o:${tavern.id}`);
    expect(buttons(octx.out.edits.at(-1).extra)).toContain(`j:ap:${job.id}`);
    await bot.sendCallback(octx, `j:ap:${job.id}`);
    expect(octx.out.answers.at(-1)).toContain('Заявка отправлена');
    expect(octx.out.edits.at(-1).text).toContain('Твоя заявка у хозяина');
  });
  describe('смена (GDD §3.14.2–§3.14.5)', () => {
    let clock;
    let activity;
    let scheduler;
    function setup(at) {
      clock = createFakeClock(at);
      activity = createActivityService({ database, clock, rngFor: () => ({ next: () => 0.99 }) }); // без провалов кругов
      scheduler = createScheduler({
        database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
        handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, 'slime.think': async () => 'done' }
      });
    }
    beforeEach(() => setup(new Date()));

    /** Чужой работник на постройке kind (cell) у хозяина, у которого склад рода на storeCell. */
    async function hireAt(kind, cell, storeCell, { practice = {} } = {}) {
      const owner = await newSlime(cell);
      const b = await building(owner, kind, cell);
      const store = await building(owner, 'storage', storeCell);
      const job = await tx((db) => jobService.openVacancy(db, owner, b.id));
      const w = await newSlime(cell);
      for (const [k, v] of Object.entries(practice)) await skill(w, k, v);
      await database.query('UPDATE slimes SET inspired_until = $2 WHERE id = $1', [w.id, new Date(clock.now().getTime() + 48 * HOUR)]);
      const app = await tx((db) => jobService.apply(db, { ...w, inspired_until: new Date(clock.now().getTime() + 48 * HOUR) }, job.id, clock.now()));
      await tx((db) => jobService.decide(db, owner, app.id, true, clock.now()));
      await database.query('DELETE FROM outbox');
      return { owner, b, store, job, w };
    }
    const putIn = (store, typeKey, quantity) => database.query(
      "INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ($1, $2, 3, 'storage', $3)", [typeKey, quantity, store.id]
    );
    const runFor = async (minutes) => {
      for (let m = 0; m < minutes; m += 60) {
        clock.advance(Math.min(60, minutes - m) * 60000);
        while (await scheduler.runOnce()) { /* события */ }
      }
    };

    /** Склад рода с монетами, чужой работник с окладом за смену (по умолчанию 2: 0→1→2). */
    async function storeWithWorker(cell, coins, salaryClicks = 2) {
      const owner = await newSlime(cell);
      const store = await building(owner, 'storage', cell);
      if (coins) await houseService.income(database, owner.house_id, cell.territory_id, 'coin_copper', coins);
      const job = await tx((db) => jobService.openVacancy(db, owner, store.id));
      for (let i = 0; i < salaryClicks; i += 1) await tx((db) => jobService.cycleTerm(db, owner, job.id, 'salary'));
      const w = await newSlime(cell);
      const app = await tx((db) => jobService.apply(db, w, job.id, clock.now()));
      await tx((db) => jobService.decide(db, owner, app.id, true, clock.now()));
      await database.query('DELETE FROM outbox');
      return { owner, store, job, w };
    }

    test('4 круга — одно сообщение: сторожил, оклад, долг хозяина; разбой при стороже нельзя; норма засчитана', async () => {
      const { owner, store, job, w } = await storeWithWorker(cells[5], 1);
      await activity.startShift(w.id);
      expect((await players.getSlime(database, w.id)).activity).toMatchObject({ type: 'shift', round: 0, rounds: 4 });
      // Сторож на смене — склад не разграбить.
      const thief = await newSlime(cells[5]);
      await expect(activity.startBanditry(thief.id, store.id)).rejects.toMatchObject({ code: 'guarded' });
      await runFor(JOBS.shiftMinutes);
      expect((await players.getSlime(database, w.id)).activity).toBeNull();
      const toWorker = await outbox(w.userId);
      expect(toWorker).toHaveLength(1); // спам-тест: за смену — одно сообщение
      expect(toWorker[0]).toMatchObject({ key: 'job.shift_done', params: { hours: 4 }, buttons: [{ data: `j:shift@${w.id}` }] });
      const lines = Object.fromEntries(toWorker[0].lines.map((l) => [l.key, l.params]));
      expect(lines['job.line_guarded']).toEqual({ hours: 4 });
      // Оклад 2 за смену (GDD §3.14.4): по кругам 0 + 1 + 0 + 1; в казне была 1 монета.
      expect(lines['job.line_paid']).toEqual({ n: 1 });    // первая половина оклада оплачена
      expect(lines['job.line_debt']).toEqual({ n: 1 });    // вторая — в долг
      expect(lines['job.line_quota']).toEqual({ day: 4, quota: 12 });
      expect((await items.spendable(database, w.id)).coin_copper).toBe(1); // оклад — в казну рода работника (GDD §4.4.1)
      expect((await outbox(owner.userId)).map((p) => p.key)).toEqual(['job.debt_owner']); // один раз, когда долг появился
      const after = await jobsRepo.getJob(database, job.id);
      expect(Number(after.day_minutes)).toBe(240);
      expect(Number(after.debt)).toBe(1);
      // Долг: новый наём закрыт; монеты на складе — долг гасится со следующей смены.
      const firedFeed = jest.spyOn(require('../../src/services/worldFeedService'), 'onFired');
      await tx((db) => jobService.fire(db, owner, job.id, clock.now()));
      expect(firedFeed.mock.calls.map(([, s, b, , opts]) => [String(s.id), Number(b.house_id), opts])).toEqual([[String(w.id), Number(owner.house_id), undefined]]);
      firedFeed.mockRestore();
      const next = await newSlime(cells[5]);
      const app = await tx((db) => jobService.apply(db, next, job.id, clock.now()));
      await expect(tx((db) => jobService.decide(db, owner, app.id, true, clock.now()))).rejects.toMatchObject({ code: 'debt' });
      // Монеты появились — проверка воркера гасит долг уволенному работнику, ему — сообщение.
      await houseService.income(database, owner.house_id, cells[5].territory_id, 'coin_copper', 10);
      await database.query('DELETE FROM outbox');
      await tx((db) => jobService.checkJobs(db, clock.now()));
      expect((await items.spendable(database, w.id)).coin_copper).toBe(2);
      expect((await outbox(w.userId)).map((p) => p.key)).toEqual(['job.debt_paid']);
      await tx((db) => jobService.decide(db, owner, app.id, true, clock.now()));
      expect((await jobsRepo.getJob(database, job.id)).slime_id).toBe(String(next.id));
    });

    test('«Стоп» на середине круга — засчитано отработанное, одно сообщение; рендер итога — со строками', async () => {
      const { job, w } = await storeWithWorker(cells[6], 100, 5); // оклад 10 за смену
      await activity.startShift(w.id);
      await runFor(90); // круг + полкруга
      expect(await activity.stop(w.id)).toBe(true);
      const msgs = await outbox(w.userId);
      expect(msgs.map((p) => p.key)).toEqual(['job.shift_stopped']);
      expect(Number((await jobsRepo.getJob(database, job.id)).day_minutes)).toBe(90);
      expect((await items.spendable(database, w.id)).coin_copper).toBe(3); // 90 из 240 мин: ⌊10 × 90/240⌋ = 3 (круг — 2, полкруга — ещё 1)
      const { renderMessage } = require('../../src/worker/sender');
      const text = renderMessage(msgs[0], 'ru');
      expect(text).toContain('ушёл со смены');
      expect(text).toContain('🛡 сторожил 1 ч');
      expect(text).toContain('📋 норма за сутки: 1/12 ч');
    });

    test('переутомление: усталость выше 100 до 150, на 150 — свалился и спит где стоит', async () => {
      const { w } = await storeWithWorker(cells[7], 100);
      await database.query('UPDATE slimes SET fatigue = 140 WHERE id = $1', [w.id]);
      await activity.startShift(w.id);
      await runFor(60);
      const s = await players.getSlime(database, w.id);
      expect(Number(s.fatigue)).toBe(OVERWORK.max);
      expect(s.activity).toMatchObject({ type: 'sleep', shelter: false });
      expect((await outbox(w.userId)).map((p) => p.key)).toEqual(['job.shift_collapsed']);
      // Со 150 смену не начать.
      await database.query("UPDATE slimes SET activity = NULL, activity_event_id = NULL WHERE id = $1", [w.id]);
      await expect(activity.startShift(w.id)).rejects.toMatchObject({ code: 'exhausted' });
    });

    test('прогулы: сутки без нормы — сообщение; два подряд — увольнение, сообщения обоим', async () => {
      const { owner, job, w } = await storeWithWorker(cells[8], 0);
      await database.query('UPDATE jobs SET debt = 0, day_minutes = 0 WHERE id = $1', [job.id]);
      const start = new Date((await jobsRepo.getJob(database, job.id)).day_started_at).getTime();
      const day = JOBS.dayHours * HOUR;
      await tx((db) => jobService.checkJobs(db, new Date(start + day + 1000)));
      expect((await outbox(w.userId)).map((p) => p.key)).toEqual(['job.absence']);
      expect((await jobsRepo.getJob(database, job.id)).absences).toBe(1);
      await tx((db) => jobService.checkJobs(db, new Date(start + 2 * day + 1000)));
      expect((await jobsRepo.getJob(database, job.id)).slime_id).toBeNull();
      expect((await outbox(w.userId)).map((p) => p.key)).toEqual(['job.absence', 'job.absent_fired']);
      expect((await outbox(owner.userId)).map((p) => p.key)).toEqual(['job.absent_fired_owner']);
    });
    test('круг смены на границе суток делится между сутками — без ложного прогула (баг 2026-12-16)', async () => {
      // Сутки кончаются через 30 мин после начала круга. 11:30 + 30 мин = норма.
      for (const [cell, checkInside] of [[cells[18], false], [cells[19], true]]) {
        const { job, w } = await storeWithWorker(cell, 0);
        const start = new Date(clock.now().getTime() - JOBS.dayHours * HOUR + 30 * 60000);
        await database.query('UPDATE jobs SET day_started_at = $2, day_minutes = $3, absences = 0 WHERE id = $1', [job.id, start, JOBS.quotaMinutes - 30]);
        await activity.startShift(w.id);
        clock.advance(40 * 60000);
        if (checkInside) await tx((db) => jobService.checkJobs(db, clock.now())); // воркер закрыл сутки посреди круга
        clock.advance(20 * 60000);
        while (await scheduler.runOnce()) { /* круг */ }
        const after = await jobsRepo.getJob(database, job.id);
        expect(after.absences).toBe(0);
        expect(Number(after.day_minutes)).toBe(30);
        expect((await outbox(w.userId)).map((p) => p.key)).not.toContain('job.absence');
      }
    });
    test('кожевник по заказу: материалы со склада рода, доспехи — на склад с подписью работника; не хватило — сторожит', async () => {
      const { owner, store, job, w } = await hireAt('tannery', cells[9], cells[10], { practice: { tanning: 30 } });
      const recipes = jobService.orderRecipes('tanner');
      expect(recipes).toContain('hide_armor');
      expect(jobService.orderRecipes('smith')).toEqual([]); // кузница — переработка, заказов нет (GDD §3.9.9)
      // Заказ — с экрана должности: рецепт по кругу до доспеха, количество 5.
      const ctx = createCtx(owner.userId);
      await bot.sendCallback(ctx, `j:o:${job.building_id}`);
      expect(ctx.out.edits.at(-1).text).toContain('Заказа нет');
      while ((await jobsRepo.getJob(database, job.id)).order_recipe !== 'hide_armor') await bot.sendCallback(ctx, `j:or:${job.id}`);
      expect((await jobsRepo.getJob(database, job.id)).order_left).toBe(5);
      expect(ctx.out.edits.at(-1).text).toContain('ещё 5 шт.');
      await putIn(store, 'hide', 12);
      await activity.startShift(w.id);
      await runFor(JOBS.shiftMinutes);
      const [msg] = await outbox(w.userId);
      expect(msg.key).toBe('job.shift_done');
      const keys = msg.lines.map((l) => l.key);
      expect(keys).toEqual(expect.arrayContaining(['job.line_crafted', 'job.line_no_materials']));
      expect(msg.lines.find((l) => l.key === 'job.line_crafted').lists.list).toEqual([{ typeKey: 'hide_armor', quantity: 4 }]); // 20 мин × 0,75 → 4 за круг
      const { rows: made } = await database.query(
        "SELECT maker_slime_id, durability FROM items WHERE container_type = 'storage' AND container_id = $1 AND type_key = 'hide_armor'", [store.id]
      );
      expect(made).toHaveLength(4);
      expect(made.every((p) => String(p.maker_slime_id) === String(w.id) && p.durability != null)).toBe(true);
      expect((await jobsRepo.getJob(database, job.id)).order_left).toBe(1);
      const { renderMessage } = require('../../src/worker/sender');
      expect(renderMessage(msg, 'ru')).toContain('сделано хозяину (на склад): ');
    });

    test('батрак (GDD §3.9.11): сеет зерно со склада фермы, урожай — туда же; дел нет — сторожит', async () => {
      const worldSim = require('../../src/sim/world');
      let t = Date.now();
      while (worldSim.seasonAt(new Date(t)).key !== 'spring') t += HOUR;
      setup(new Date(t + HOUR));
      const { b, w } = await hireAt('farm', cells[11], cells[12], { practice: {} });
      await putIn(b, 'wild_grain', 10);
      await activity.startShift(w.id);
      await runFor(JOBS.shiftMinutes);
      const [msg] = await outbox(w.userId);
      const lines = Object.fromEntries(msg.lines.map((l) => [l.key, l.params]));
      expect(lines['job.line_sown']).toEqual({ n: 8 });
      expect(lines).not.toHaveProperty(['job.line_no_seeds']);
      expect((await land.getBuilding(database, b.id)).state.yard.crop.growth).toBeGreaterThan(0);
    });
  });
  describe('добывающие постройки и смотритель усадьбы (GDD §3.9.4, §3.14.3)', () => {
    const landService = require('../../src/services/landService');
    const reserves = require('../../src/repositories/reserves');
    const worldSim = require('../../src/sim/world');
    const { BUILDINGS } = require('../../src/constants/buildings');
    const { STEWARD } = require('../../src/constants/jobs');
    let clock;
    let activity;
    let scheduler;
    let roundSeq; // броски одного круга: [успех, качество] — у каждого круга свой rng
    let hills;    // клетки холмов на разных ничьих территориях (не стартовая зона)
    function setup(at) {
      clock = createFakeClock(at);
      activity = createActivityService({ database, clock, rngFor: () => { const seq = [...roundSeq]; return { next: () => (seq.length ? seq.shift() : 0.5) }; } });
      scheduler = createScheduler({
        database, clock, logger: { error: (...a) => { throw new Error(a.join(' ')); } },
        handlers: { ...BACKGROUND_NOOP, [activity.ACTIVITY_EVENT]: activity.handleActivityEvent, 'slime.think': async () => 'done' }
      });
    }
    beforeAll(async () => {
      const { rows } = await database.query(`SELECT DISTINCT ON (c.territory_id) c.q, c.r, c.territory_id FROM cells c
        JOIN territories t ON t.id = c.territory_id
        WHERE NOT t.is_starter_zone AND t.owner_house_id IS NULL AND c.terrain = 'hill' ORDER BY c.territory_id, c.q, c.r LIMIT 6`);
      hills = rows;
    });
    beforeEach(() => { roundSeq = [0.99]; setup(new Date()); });
    const runFor = async (minutes) => {
      for (let m = 0; m < minutes; m += 60) {
        clock.advance(Math.min(60, minutes - m) * 60000);
        while (await scheduler.runOnce()) { /* события */ }
      }
    };
    /** Чужой работник (по заявке) в постройке kind на клетке cell. */
    async function ownWorker(kind, cell, practice = {}) {
      const owner = await newSlime(cell);
      const b = await building(owner, kind, cell);
      const job = await tx((db) => jobService.openVacancy(db, owner, b.id));
      const w = await newSlime(cell);
      for (const [k, v] of Object.entries(practice)) await skill(w, k, v);
      const app = await tx((db) => jobService.apply(db, w, job.id, clock.now()));
      await tx((db) => jobService.decide(db, owner, app.id, true, clock.now()));
      await database.query('DELETE FROM outbox');
      return { owner, b, job, w };
    }
    const storageOf = async (b) => (await database.query(
      "SELECT type_key, quality, quantity FROM items WHERE container_type = 'storage' AND container_id = $1 ORDER BY quality", [b.id]
    )).rows.map((r) => ({ type: r.type_key, quality: r.quality, n: Number(r.quantity) }));

    test('каменотёс: 4 круга — 4 камня 🔴 на склад каменоломни, запас ×2 и −4; одно сообщение', async () => {
      const cell = hills[0];
      const counts = await reserves.terrainCounts(database, cell.territory_id);
      const base = worldSim.reserveMax('stone', counts);
      expect((await reserves.lockReserve(database, cell.territory_id, 'stone')).max).toBe(base); // до постройки
      roundSeq = [0.1, 0.995]; // удача; 0,995 — хорошее (последний 1 %)
      const { b, w } = await ownWorker('quarry', cell, { mining: 10 });
      expect(jobService.postOf(b)).toMatchObject({ post: 'stonecutter', skill: 'mining', extract: true });
      await activity.startShift(w.id);
      await runFor(JOBS.shiftMinutes);
      expect(await storageOf(b)).toEqual([{ type: 'stone', quality: 4, n: 4 }]);
      const r = await reserves.lockReserve(database, cell.territory_id, 'stone');
      expect(r).toMatchObject({ max: base * 2, amount: base * 2 - 4 });
      const msgs = await outbox(w.userId);
      expect(msgs).toHaveLength(1); // спам-тест: за смену — одно сообщение
      const line = msgs[0].lines.find((l) => l.key === 'job.line_extracted');
      expect(line).toMatchObject({ params: { q: '🔴4' }, lists: { list: [{ typeKey: 'stone', quantity: 4 }] } });
      const { renderMessage } = require('../../src/worker/sender');
      expect(renderMessage(msgs[0], 'ru')).toContain('⛏ добыто на склад постройки: 🪨 Камень ×4 (🔴4)');
      // Практика навыка добычи растёт у работника.
      expect(Number((await items.getSkill(database, w.id, 'mining')).practice)).toBeGreaterThan(10);
      // Хозяину в сводку: «добыто».
      const { rows: [entry] } = await database.query("SELECT params FROM journal_entries WHERE type = 'job.worked' AND slime_id = $1", [w.id]);
      expect(entry.params.extracted).toEqual({ stone: 4 });
    });

    test('промах — «кругов без добычи», запас не тронут; истощён — только сторожит (без рейда)', async () => {
      const cell = hills[1];
      roundSeq = [0.999]; // мимо
      const { b, w } = await ownWorker('copper_mine', cell, { mining: 0 });
      await activity.startShift(w.id);
      await runFor(JOBS.shiftMinutes);
      let [msg] = await outbox(w.userId);
      expect(Object.fromEntries(msg.lines.map((l) => [l.key, l.params]))['job.line_missed']).toEqual({ n: 4 });
      expect(await storageOf(b)).toEqual([]);
      const r = await reserves.lockReserve(database, cell.territory_id, 'copper_ore');
      expect(r.amount).toBe(r.max);
      // Запас истощён — сторожит, сообщение со строкой «истощён».
      await reserves.setReserve(database, cell.territory_id, 'copper_ore', 0, { depletedAt: clock.now() });
      await database.query('DELETE FROM outbox');
      roundSeq = [0.1, 0.1];
      await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL, fatigue = 0 WHERE id = $1', [w.id]);
      await activity.startShift(w.id);
      await runFor(JOBS.shiftMinutes);
      [msg] = await outbox(w.userId);
      const keys = msg.lines.map((l) => l.key);
      expect(keys).toEqual(expect.arrayContaining(['job.line_depleted', 'job.line_guarded']));
      expect(keys).not.toContain('job.line_extracted');
    });

    test('стройка: только на своей земле и своей местности; меню — по местности; готова — запас сразу ×2', async () => {
      const cell = hills[2];
      const owner = await newSlime(cell);
      await expect(tx((db) => landService.startSite(db, owner, 'quarry'))).rejects.toMatchObject({ code: 'not_owner' });
      await land.setOwner(database, cell.territory_id, owner.house_id, new Date());
      await expect(tx((db) => landService.startSite(db, owner, 'fishing_hut'))).rejects.toMatchObject({ code: 'wrong_terrain' });
      const { kindsFor } = require('../../src/views/houseView');
      const kinds = kindsFor({ quarters: null, terrain: 'hill' }).map((k) => k.kind);
      expect(kinds).toEqual(expect.arrayContaining(['quarry', 'copper_mine', 'hunting_lodge']));
      expect(kinds).not.toContain('tannery'); // мастерские на переработке (GDD §3.9.4, 2026-12-14)
      expect(kinds).not.toContain('fishing_hut');
      // Половина запаса выбрана — после постройки остаток растёт на прежний максимум.
      const base = (await reserves.lockReserve(database, cell.territory_id, 'stone')).max;
      await reserves.setReserve(database, cell.territory_id, 'stone', base / 2);
      const site = await tx((db) => landService.startSite(db, owner, 'quarry'));
      expect(BUILDINGS.quarry.builder).toBe(0);
      await tx((db) => landService.completeBuilding(db, site, new Date()));
      const { rows: [r] } = await database.query("SELECT amount, max FROM territory_reserves WHERE territory_id = $1 AND resource = 'stone'", [cell.territory_id]);
      expect(r).toEqual({ amount: base / 2 + base, max: base * 2 });
      // На клетке уже постройка — второй (кроме шалаша) нельзя.
      await expect(tx((db) => landService.startSite(db, owner, 'copper_mine'))).rejects.toMatchObject({ code: 'cell_taken' });
      // Постройки не стало — максимум прежний, остаток обрезан.
      await land.setStatus(database, site.id, 'abandoned', { at: new Date() });
      expect(await reserves.lockReserve(database, cell.territory_id, 'stone')).toMatchObject({ max: base, amount: base });
    });

    test('склад добывающей постройки: только свой ресурс; главный склад клетки — не он; его можно разграбить', async () => {
      const cell = hills[3];
      const owner = await newSlime(cell);
      const b = await building(owner, 'quarry', cell);
      await items.addToInventory(database, owner.id, { typeKey: 'stone', quantity: 5 });
      await items.addToInventory(database, owner.id, { typeKey: 'wood', quantity: 2 });
      const inv = await items.listInventory(database, owner.id);
      const wood = inv.find((i) => i.type_key === 'wood');
      const stone = inv.find((i) => i.type_key === 'stone');
      expect(await houseService.storageHere(database, owner)).toBeNull(); // для «положить всё» АФК — не он
      expect((await houseService.storagesHere(database, owner)).map((x) => x.kind)).toEqual(['quarry']);
      await expect(tx((db) => houseService.putToStorage(db, owner, wood.id, 2, b.id))).rejects.toMatchObject({ code: 'only_kind' });
      await tx((db) => houseService.putToStorage(db, owner, stone.id, 5, b.id));
      expect(await storageOf(b)).toEqual([{ type: 'stone', quality: 3, n: 5 }]);
      expect(houseService.STORAGE_KINDS).toEqual(expect.arrayContaining(['storage', 'manor', 'hut', 'quarry', 'hunting_lodge']));
      const thief = await newSlime(cell);
      await activity.startBanditry(thief.id, b.id); // работника на смене нет — грабь
      expect((await players.getSlime(database, thief.id)).activity).toMatchObject({ type: 'banditry', buildingId: Number(b.id) });
    });

    test('смотритель усадьбы: «Управление», сторожит и находит медную монету в казну рода (GDD §4.4.1)', async () => {
      const cell = hills[4];
      expect(jobService.postOf({ kind: 'manor' })).toMatchObject({ post: 'warden', skill: 'management' });
      expect(jobService.postOf({ kind: 'tavern' })).toMatchObject({ post: 'keeper', skill: 'guarding' });
      expect(jobService.postOf({ kind: 'town_hall' })).toMatchObject({ post: 'mayor' });
      roundSeq = [STEWARD.base / 2]; // монета в каждом круге
      const { b, w } = await ownWorker('manor', cell);
      await activity.startShift(w.id);
      await runFor(JOBS.shiftMinutes);
      expect(await storageOf(b)).toEqual([]); // монет на складах нет
      expect(Number((await database.query("SELECT quantity FROM items WHERE container_type = 'house_stock' AND container_id = $1 AND type_key = 'coin_copper'", [b.house_id])).rows[0]?.quantity || 0)).toBe(4);
      const [msg] = await outbox(w.userId);
      const lines = Object.fromEntries(msg.lines.map((l) => [l.key, l.params]));
      expect(lines['job.line_coins']).toEqual({ n: 4 });
      expect(lines['job.line_guarded']).toEqual({ hours: 4 });
      const lucky = Number((await items.getSkill(database, w.id, 'management')).practice);
      expect(lucky).toBeGreaterThan(0);
      await database.query("UPDATE slime_skills SET practice = 0 WHERE slime_id = $1 AND skill = 'management'", [w.id]);
      // Без удачи — монет нет, практика та же (2026-12-25; раньше — вполовину).
      roundSeq = [0.99];
      await database.query('DELETE FROM outbox');
      await database.query('UPDATE slimes SET activity = NULL, activity_event_id = NULL, fatigue = 0 WHERE id = $1', [w.id]);
      await activity.startShift(w.id);
      await runFor(JOBS.shiftMinutes);
      expect(await storageOf(b)).toEqual([]); // монет на складах нет
      expect(Number((await database.query("SELECT quantity FROM items WHERE container_type = 'house_stock' AND container_id = $1 AND type_key = 'coin_copper'", [b.house_id])).rows[0]?.quantity || 0)).toBe(4);
      expect((await outbox(w.userId))[0].lines.map((l) => l.key)).not.toContain('job.line_coins');
      expect(Number((await items.getSkill(database, w.id, 'management')).practice)).toBeCloseTo(lucky, 5);
    });
  });
  describe('работа в АФК и самоиграйке (GDD §3.14.6–§3.14.7)', () => {
    let clock;
    let activity;
    let afk;
    let scheduler;
    const sure = { next: () => 0.99 }; // без провалов кругов и отравлений
    function setup(at) {
      clock = createFakeClock(at);
      const movement = createMovementService({ database, clock, random: () => 0.99 });
      activity = createActivityService({ database, clock, rngFor: () => sure });
      const combat = createCombatService({ database, clock, rng: sure });
      afk = createAfkService({ database, clock, movement, activity, combat, random: () => 0.99 });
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
    }
    const runFor = async (minutes) => {
      for (let m = 0; m < minutes; m += 10) {
        clock.advance(Math.min(10, minutes - m) * 60000);
        while (await scheduler.runOnce()) { /* события */ }
      }
    };
    const fed = () => JSON.stringify(['berries', 'fried_fish', 'flatbread'].map((food) => ({ food, quality: 3, eaten_at: clock.now().toISOString() })));

    /** Кладовщик (свой оклад 0) у чужого хозяина: нанят на cell, потом стоит на workerCell. */
    async function hired(cell, workerCell) {
      const owner = await newSlime(cell);
      const b = await building(owner, 'storage', cell);
      const job = await tx((db) => jobService.openVacancy(db, owner, b.id));
      const until = new Date(clock.now().getTime() + 48 * HOUR);
      const w = await newSlime(cell);
      await database.query('UPDATE slimes SET inspired_until = $2 WHERE id = $1', [w.id, until]);
      const app = await tx((db) => jobService.apply(db, { ...w, inspired_until: until }, job.id, clock.now()));
      await tx((db) => jobService.decide(db, owner, app.id, true, clock.now()));
      await database.query('UPDATE slimes SET q = $2, r = $3, fatigue = 0, food_slots = $4 WHERE id = $1', [w.id, workerCell.q, workerCell.r, fed()]);
      await database.query('DELETE FROM outbox');
      return { owner, b, job, w };
    }

    test('АФК: сам идёт к постройке и работает до нормы, с усталостью 90 — сперва спит; по сообщению на смену', async () => {
      setup(new Date());
      const { job, w } = await hired(cells[13], cells[14]);
      await database.query('UPDATE slimes SET afk = true WHERE id = $1', [w.id]);
      expect(await afk.think(w.id)).toBe('move');
      await runFor(60);
      expect((await players.getSlime(database, w.id)).activity).toMatchObject({ type: 'shift' });
      await runFor(22 * 60);
      expect(Number((await jobsRepo.getJob(database, job.id)).day_minutes)).toBe(JOBS.quotaMinutes);
      const keys = (await outbox(w.userId)).map((p) => p.key);
      expect(keys.filter((k) => k === 'job.shift_done')).toHaveLength(JOBS.quotaMinutes / JOBS.shiftMinutes); // спам-тест: одно на смену
      expect(keys.filter((k) => k !== 'job.shift_done')).toEqual([]);
      const { rows: slept } = await database.query("SELECT 1 FROM journal_entries WHERE slime_id = $1 AND type = 'sleep.done'", [w.id]);
      expect(slept.length).toBeGreaterThanOrEqual(1); // после двух смен усталость ≥ 90 — спал до третьей
      // Норма выполнена — больше не на смене.
      const s = await players.getSlime(database, w.id);
      expect(s.activity?.type).not.toBe('shift');
    });

    test('между кругами АФК ест из сумки, если слот сытости пуст', async () => {
      setup(new Date());
      const { w } = await hired(cells[15], cells[15]);
      await database.query("UPDATE slimes SET afk = true, food_slots = '[]' WHERE id = $1", [w.id]);
      await activity.startShift(w.id);
      await tx((db) => items.addToInventory(db, w.id, { typeKey: 'berries', quantity: 2 }));
      await runFor(60);
      expect((await players.getSlime(database, w.id)).food_slots.map((f) => f.food)).toEqual(['berries']);
      expect((await items.countByType(database, w.id)).berries).toBe(1);
      expect((await players.getSlime(database, w.id)).activity).toMatchObject({ type: 'shift', round: 1 });
    });

    test('самоиграйка: смена до характера, шутка характера в итоге и в журнале; хозяину — «💼 работники» в сводке', async () => {
      setup(new Date());
      const o = await newSlime(cells[14]);
      const b = await building(o, 'smithy', cells[14]);
      const job = await tx((db) => jobService.openVacancy(db, o, b.id));
      const until = new Date(clock.now().getTime() + 48 * HOUR);
      const s = await newSlime(cells[14]);
      await skill(s, JOB_POSTS.smithy.skill, JOB_POSTS.smithy.minPractice);
      await database.query('UPDATE slimes SET inspired_until = $2, temperament = $3, fatigue = 0, food_slots = $4, autoplay_since = $5 WHERE id = $1',
        [s.id, until, 'hamster', fed(), clock.now()]);
      const app = await tx((db) => jobService.apply(db, { ...s, inspired_until: until }, job.id, clock.now()));
      await tx((db) => jobService.decide(db, o, app.id, true, clock.now()));
      await database.query('DELETE FROM outbox');
      expect(await afk.autoplayThink(await players.getSlime(database, s.id), clock.now())).toBe('autoplay:shift');
      const { rows: [joke] } = await database.query("SELECT params FROM journal_entries WHERE slime_id = $1 AND type = 'autoplay.work'", [s.id]);
      expect(joke.params).toEqual({ temperament: 'hamster', kind: 'smithy' });
      await runFor(JOBS.shiftMinutes);
      const [done] = (await outbox(s.userId)).filter((p) => p.key === 'job.shift_done');
      expect(done.joke).toMatchObject({ key: 'journal.autoplay_work_hamster' });
      const { renderMessage } = require('../../src/worker/sender');
      const text = renderMessage(done, 'ru');
      expect(require('../../src/locales').translate('ru', 'journal.autoplay_work_hamster').some((j) => text.includes(j.replaceAll('{{name}}', s.name).replaceAll('{{kind}}', 'Кузница')))).toBe(true);
      // Сводка хозяина: строка о работнике (запись — в журнале рода-владельца).
      await database.query('UPDATE users SET last_digest_at = $2 WHERE user_id = $1', [o.userId, new Date(Date.now() - HOUR)]);
      const digest = createDigestService({ database, clock: { now: () => new Date(Date.now() + 60000) }, random: () => 0 });
      const dtext = await tx((db) => digest.sendDigest(db, o.userId, { enqueue: false }));
      expect(dtext).toContain('💼 работники:');
      expect(dtext).toContain(`Кузнец ${s.name} — 4 ч`);
    });
  });

  test('/admin_shift: выбранный слайм — смотритель усадьбы рода и на смене, вдохновение — пробное; повтор — «уже»; синтаксис; занятому — отказ; не админу — тишина', async () => {
    const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
    const prevAdmins = process.env.ADMIN_IDS;
    const me = await newSlime(cells[14], { inspired: false });
    process.env.ADMIN_IDS = String(me.userId);
    const clock = createFakeClock(new Date());
    registerAdminHandlers(bot, { database, activity: createActivityService({ database, clock }) });
    const admin = createCtx(me.userId);
    const send = async (arg) => { admin.match = arg; await bot.sendCommand(admin, 'admin_shift'); return admin.out.replies.at(-1)?.text; };

    expect(await send('x')).toContain('Синтаксис: /admin_shift');
    expect((await players.getSlime(database, me.id)).activity).toBeNull();

    expect(await send('')).toMatch(/^💼 Выбранный слайм на смене: Усадьба, клетка/);
    const s = await players.getSlime(database, me.id);
    expect(s.activity).toMatchObject({ type: 'shift', post: 'warden', kind: 'manor' });
    expect(new Date(s.inspired_until).getTime()).toBeGreaterThan(Date.now());
    const job = await jobsRepo.jobOfSlime(database, me.id);
    expect(job).toMatchObject({ post: 'warden', kind: 'manor', house_id: me.house_id });
    expect([Number(s.q), Number(s.r)]).toEqual([Number(job.q), Number(job.r)]);

    expect(await send('')).toMatch(/^💼 Выбранный слайм уже на смене: Усадьба/);
    expect((await database.query('SELECT count(*)::int AS n FROM jobs WHERE house_id = $1', [me.house_id])).rows[0].n).toBe(1);

    await database.query("UPDATE slimes SET activity = $2 WHERE id = $1", [me.id, { type: 'gather', started_at: new Date().toISOString() }]);
    expect(await send('')).toContain('Слайм занят');

    const other = await newSlime(cells[15]);
    const stranger = createCtx(other.userId);
    stranger.match = '';
    await bot.sendCommand(stranger, 'admin_shift');
    expect(stranger.out.replies).toHaveLength(0);
    expect((await players.getSlime(database, other.id)).activity).toBeNull();
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('/admin_applicant: Мишень со страной подаёт заявку в усадьбу, хозяину — «📨 Заявка» с родом и страной; нанята → повтор none — без страны; синтаксис; не админу — тишина', async () => {
    const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
    const { renderMessage } = require('../../src/worker/sender');
    const prevAdmins = process.env.ADMIN_IDS;
    const me = await newSlime(cells[16]);
    process.env.ADMIN_IDS = String(me.userId);
    registerAdminHandlers(bot, { database, activity: createActivityService({ database, clock: createFakeClock(new Date()) }) });
    const admin = createCtx(me.userId);
    const send = async (arg) => { admin.match = arg; await bot.sendCommand(admin, 'admin_applicant'); return admin.out.replies.at(-1)?.text; };

    expect(await send('x')).toContain('Синтаксис: /admin_applicant');
    expect(await outbox(me.userId)).toHaveLength(0);

    expect(await send('')).toMatch(/^📨 Мишень подала заявку смотрителем в усадьбу \(.+\); её род — в стране «🎯 Земли Мишени»/);
    let msgs = await outbox(me.userId);
    expect(msgs).toHaveLength(1);
    expect(renderMessage(msgs[0], 'ru')).toMatch(/^📨 Заявка: Мишень \(род 🎯 Мишень[^,]*, страна «🎯 Земли Мишени»\) хочет работать — Смотритель/);
    const appId = Number(msgs[0].buttons[0].data.split(':')[2]);

    // Хозяин нанимает — строка «Работник» со страной.
    const owner = createCtx(me.userId);
    await bot.sendCallback(owner, `j:ok:${appId}`);
    expect(owner.out.edits.at(-1).text).toMatch(/Работник: <b>Мишень<\/b> \(род 🎯 Мишень[^,]*, страна «🎯 Земли Мишени»\)/);

    // Повтор без страны: нанятая Мишень снова на вакансии и подаёт заявку заново.
    expect(await send('none')).toContain('её род — без страны');
    msgs = await outbox(me.userId);
    expect(renderMessage(msgs.at(-1), 'ru')).toMatch(/^📨 Заявка: Мишень \(род 🎯 Мишень[^)]*\) хочет работать/);
    expect(renderMessage(msgs.at(-1), 'ru')).not.toContain('страна');
    const manorJobs = await database.query("SELECT slime_id FROM jobs WHERE house_id = $1 AND post = 'warden'", [me.house_id]);
    expect(manorJobs.rows).toEqual([{ slime_id: null }]);

    const other = await newSlime(cells[17]);
    const stranger = createCtx(other.userId);
    stranger.match = '';
    await bot.sendCommand(stranger, 'admin_applicant');
    expect(stranger.out.replies).toHaveLength(0);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });
});
