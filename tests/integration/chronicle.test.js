'use strict';

// Летопись мира (GDD §8.2.3): события в обе темы группы, «первое» — один раз, шутка без повтора,
// отправка в @AFKSlime с id сообщения. Нужна DATABASE_URL_TEST.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { ensurePlayer } = require('../../src/services/playerService');
const { createSender } = require('../../src/worker/sender');
const worldFeed = require('../../src/services/worldFeedService');
const players = require('../../src/repositories/players');
const world = require('../../src/repositories/world');
const { MILESTONES } = require('../../src/constants/skills');
const { assertTelegramHtml } = require('../utils/telegram-html');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;
const ENV_KEYS = ['WORLD_FEED_CHAT_ID', 'WORLD_FEED_THREAD_RU', 'WORLD_FEED_THREAD_EN', 'BOT_ENV'];

describeDb('летопись мира (PostgreSQL)', () => {
  const prevEnv = {};
  let nextUser = 51000;
  const tx = (fn) => database.transaction(fn);

  beforeAll(async () => {
    for (const k of ENV_KEYS) prevEnv[k] = process.env[k];
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE items, slime_skills, outbox, journal_entries, buildings, slimes, houses, world_firsts, titles,
      scheduled_events, cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
  });

  beforeEach(async () => {
    delete process.env.BOT_ENV;
    process.env.WORLD_FEED_CHAT_ID = '@AFKSlime';
    process.env.WORLD_FEED_THREAD_RU = '4034';
    process.env.WORLD_FEED_THREAD_EN = '4037';
    await database.query('DELETE FROM outbox');
  });

  afterAll(async () => {
    for (const k of ENV_KEYS) {
      if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
    }
    await database.close();
  });

  async function newPlayer(name) {
    const { slime } = await ensurePlayer(database, { userId: ++nextUser, firstName: 'T', language: 'ru' });
    if (name) await database.query('UPDATE slimes SET name = $2 WHERE id = $1', [slime.id, name]);
    return players.getSlime(database, slime.id);
  }
  const feed = async () => (await database.query("SELECT * FROM outbox WHERE kind = 'feed' ORDER BY id")).rows;
  const events = async () => (await feed()).filter((m) => m.payload.lang === 'ru').map((m) => m.payload.key);

  test('новый род: в обе темы @AFKSlime, одна и та же шутка; отправлено — с id сообщения; повторный /start — тишина', async () => {
    const slime = await newPlayer();
    const rows = await feed();
    expect(rows.map((m) => [m.payload.key, m.payload.lang, m.payload.thread, m.payload.chat])).toEqual([
      ['feed.new_house', 'ru', 4034, '@AFKSlime'], ['feed.new_house', 'en', 4037, '@AFKSlime']
    ]);
    expect(rows[0].payload.joke.i).toBe(rows[1].payload.joke.i);

    const sent = [];
    let id = 700;
    const api = { sendMessage: async (chatId, text, extra) => { assertTelegramHtml(text, extra); sent.push({ chatId, text, extra }); return { message_id: ++id }; } };
    await createSender({ database, api, logger: { error: () => {} } }).runOnce();
    expect(sent.map((m) => [m.chatId, m.extra.message_thread_id])).toEqual([['@AFKSlime', 4034], ['@AFKSlime', 4037]]);
    expect(sent[0].text).toMatch(/^📜 <b>ЛЕТОПИСЬ · НОВЫЕ РОДЫ<\/b>\n🐣 .*<b>.+<\/b>.*\n<i>.+<\/i>\n\n#Летопись #НовыеРоды$/);
    expect(sent[1].text).toContain('#Chronicle #NewHouses');
    expect((await feed()).map((m) => [m.status, Number(m.message_id)])).toEqual([['sent', 701], ['sent', 702]]);

    await ensurePlayer(database, { userId: nextUser, firstName: 'T', language: 'ru' });
    expect(await worldFeed.onNewHouse(database, slime)).toBe(false);
    expect((await feed()).length).toBe(2);
  });

  test('мастерство: первый в мире; другой род — первое мастерство рода; второй навык того же рода — тишина', async () => {
    const a = await newPlayer('<Бульк>');
    const b = await newPlayer();
    await database.query('DELETE FROM outbox');
    expect(await tx((db) => worldFeed.onSkillMastered(db, a, 'woodcutting'))).toBe(true);
    expect(await tx((db) => worldFeed.onSkillMastered(db, b, 'woodcutting'))).toBe(false);
    expect(await tx((db) => worldFeed.onSkillMastered(db, b, 'mining'))).toBe(true); // первый в мире — без «первого у рода»
    expect(await tx((db) => worldFeed.onSkillMastered(db, a, 'fishing'))).toBe(true);
    expect(await tx((db) => worldFeed.onSkillMastered(db, a, 'fishing'))).toBe(false);
    expect(await events()).toEqual(['feed.first_mastery', 'feed.house_mastery', 'feed.first_mastery', 'feed.first_mastery']);
    // Имя — ввод игрока: экранировано.
    expect((await feed())[0].payload.params.name).toBe('&lt;Бульк&gt;');
  });

  test('вехи: первым в мире — один раз на веху; перескок через две — обе', async () => {
    const a = await newPlayer();
    const b = await newPlayer();
    await database.query('DELETE FROM outbox');
    const [m1, m2] = MILESTONES;
    await tx((db) => worldFeed.onSkillProgress(db, a, 'cooking', { practice: m1 - 1 }, { practice: m1 }));
    await tx((db) => worldFeed.onSkillProgress(db, b, 'cooking', { practice: m1 - 1 }, { practice: m2 + 1 }));
    await tx((db) => worldFeed.onSkillProgress(db, a, 'cooking', { practice: m1 }, { practice: m1 + 1 }));
    const ms = (await feed()).filter((m) => m.payload.lang === 'ru').map((m) => m.payload.params.m);
    expect(ms).toEqual([m1, m2]);
  });

  test('первый в мире зверь: молодой и взрослый — один вид; изделие — один раз', async () => {
    const a = await newPlayer();
    await database.query('DELETE FROM outbox');
    expect(await tx((db) => worldFeed.onMonsterKilled(db, a, 'pack_leader_young'))).toBe(true);
    expect(await tx((db) => worldFeed.onMonsterKilled(db, a, 'pack_leader'))).toBe(false);
    expect(await tx((db) => worldFeed.onCrafted(db, a, 'stone_pick'))).toBe(true);
    expect(await tx((db) => worldFeed.onCrafted(db, a, 'stone_pick'))).toBe(false);
    expect(await events()).toEqual(['feed.first_kill', 'feed.first_craft']);
  });

  test('шутка события не повторяется подряд (пул 3 — три разные)', async () => {
    const a = await newPlayer();
    await database.query('DELETE FROM outbox');
    for (let i = 0; i < 3; i += 1) await tx((db) => worldFeed.onNewSlime(db, a));
    const used = (await feed()).filter((m) => m.payload.lang === 'ru').map((m) => m.payload.joke.i);
    expect(new Set(used).size).toBe(3);
  });

  test('стройка без шалашей; наём — только в чужой род; титул — один раз', async () => {
    const a = await newPlayer();
    const b = await newPlayer();
    await database.query('DELETE FROM outbox');
    const t = { name_ru: 'Луг', name_en: 'Meadow' };
    expect(await tx((db) => worldFeed.onSiteStarted(db, { kind: 'hut', house_id: a.house_id }, t))).toBe(false);
    expect(await tx((db) => worldFeed.onSiteStarted(db, { kind: 'smithy', house_id: a.house_id }, t))).toBe(true);
    expect(await tx((db) => worldFeed.onBuilt(db, { kind: 'hut', house_id: a.house_id }, t))).toBe(false);
    expect(await tx((db) => worldFeed.onHire(db, a, { house_id: a.house_id }, 'smith'))).toBe(false);
    expect(await tx((db) => worldFeed.onHire(db, b, { house_id: a.house_id }, 'smith'))).toBe(true);
    const { rows: [d] } = await database.query('SELECT id FROM districts ORDER BY id LIMIT 1');
    await database.query("INSERT INTO titles (kind, unit_id, house_id, since) VALUES ('county', $1, $2, now())", [d.id, a.house_id]);
    expect(await tx((db) => worldFeed.announceTitles(db))).toBe(1);
    expect(await tx((db) => worldFeed.announceTitles(db))).toBe(0);
    expect(await events()).toEqual(['feed.site_started', 'feed.hire', 'feed.title_county']);
  });

  test('без настроенной группы — ничего не ставится, но «первое» запоминается', async () => {
    delete process.env.WORLD_FEED_CHAT_ID;
    const a = await newPlayer();
    expect(await feed()).toHaveLength(0);
    process.env.WORLD_FEED_CHAT_ID = '@AFKSlime';
    expect(await worldFeed.onNewHouse(database, a)).toBe(false);
  });
});
