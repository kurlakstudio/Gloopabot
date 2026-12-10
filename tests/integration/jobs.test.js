// Работа и наём, слой 1 (GDD §3.14.1): вакансия, заявка, наём, увольнение, экраны. Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createActivityService } = require('../../src/services/activityService');
const { createMovementService } = require('../../src/services/movementService');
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
      WHERE NOT t.is_starter_zone AND c.terrain IN ('field', 'meadow') ORDER BY c.territory_id, c.q, c.r LIMIT 6`);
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
    expect(jobService.postOf({ kind: 'smithy' })).toMatchObject({ post: 'smith', skill: 'smithing', minPractice: 25 });
    expect(jobService.postOf({ kind: 'library' })).toMatchObject({ perk: 'literacy' });
    expect(JOBS.quotaMinutes / JOBS.dayHours / 60).toBe(0.5); // норма — половина времени
    expect(Object.keys(JOB_POSTS)).not.toContain('hut');
  });

  test('вакансия → заявка чужого → «Нанять»: нанят, прочие заявки отклонены, сообщения обоим', async () => {
    const owner = await newSlime(cells[0]);
    const smithy = await building(owner, 'smithy', cells[0]);
    const job = await tx((db) => jobService.openVacancy(db, owner, smithy.id));
    expect(job).toMatchObject({ post: 'smith', min_practice: 25, salary_amount: 0, slime_id: null });
    await expect(tx((db) => jobService.openVacancy(db, owner, smithy.id))).rejects.toMatchObject({ code: 'exists' });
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
    expect(buttons(scr.extra)).toEqual(expect.arrayContaining([`j:o:${smithy.id}`, 'j:quit']));
    await bot.sendCallback(wctx, 'j:quit');
    expect((await jobsRepo.getJob(database, job.id)).slime_id).toBeNull();
    expect((await outbox(owner.userId)).at(-1)).toMatchObject({ key: 'job.quit' });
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
});
