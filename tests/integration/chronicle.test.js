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
const { renderFeed } = require('../../src/worker/sender');
const { registerAdminHandlers } = require('../../src/handlers/admin-handlers');
const { createFakeBot, createCtx } = require('../utils/fake-bot');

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

  test('босс: сообщение — с его картинкой в обе темы (одна загрузка); не вышло — текстом; прочие события — текстом', async () => {
    const slime = await newPlayer('Буль');
    const names = { territory: { ru: 'Ягодный луг', en: 'Berry Meadow' } };
    const run = async (sendPhoto) => {
      const sent = [];
      const api = {
        sendMessage: async (chat, text, extra) => { assertTelegramHtml(text, extra); sent.push({ chat, text, thread: extra.message_thread_id }); return { message_id: 1 }; },
        sendPhoto: async (chat, media, extra) => { assertTelegramHtml(extra.caption, extra); sent.push({ chat, media, text: extra.caption, thread: extra.message_thread_id }); return sendPhoto(); }
      };
      await createSender({ database, api, logger: { error: () => {} } }).runOnce();
      expect((await feed()).every((m) => m.status === 'sent')).toBe(true);
      await database.query('DELETE FROM outbox');
      return sent;
    };
    const ok = async () => ({ message_id: 9, photo: [{ file_id: 'small' }, { file_id: 'big' }] });

    await database.query('DELETE FROM outbox');
    await tx((db) => worldFeed.onRaidSpawn(db, names, 'jam_giant_young', 'berries'));
    expect((await feed())[0].payload.boss).toBe('jam_giant_young');
    const [ruMsg, enMsg] = await run(ok);
    expect(ruMsg).toMatchObject({ chat: '@AFKSlime', thread: 4034, media: { filename: 'jam_giant_young.jpg' } });
    expect(ruMsg.text).toContain('Вареньице');
    expect(enMsg).toMatchObject({ thread: 4037, media: 'big' });

    await tx((db) => worldFeed.onRaidDefeated(db, names, { boss_key: 'giant_crab', resource: 'game', territory_id: null }, { ...slime, temperament: 'brawler' }));
    expect((await feed())[0].payload).toMatchObject({ boss: 'giant_crab', bossScene: { scene: 'victory', winner: { slimeId: Number(slime.id), temperament: 'brawler' } } });
    const failed = await run(async () => { throw new Error('Bad Request'); });
    expect(failed.filter((m) => !m.media)).toHaveLength(2); // текстом — в обе темы

    // Победа — своя картинка со слаймом: в кеше не путается с рождением того же босса.
    await tx((db) => worldFeed.onRaidDefeated(db, names, { boss_key: 'jam_giant_young', resource: 'berries', territory_id: null }, { ...slime, temperament: 'coward' }));
    const won = await run(ok);
    expect(won.map((m) => m.media?.filename || m.media)).toEqual(['jam_giant_young.victory.own_coward.jpg', 'big']);

    await tx((db) => worldFeed.onRuinsDungeon(db, { id: null, name_ru: 'Луг', name_en: 'Meadow' }));
    expect((await run(ok))[0].media.filename).toBe('ruin_guardian.jpg');
    // Постройка: закладка — стройка, готова — здание; усадьба и ратуша — тоже с картинкой.
    const t = { id: null, name_ru: 'Луг', name_en: 'Meadow' };
    const farm = { kind: 'farm', house_id: slime.house_id };
    await tx((db) => worldFeed.onSiteStarted(db, farm, t));
    expect((await run(ok)).map((m) => m.media.filename || m.media)).toEqual(['building.farm.site.jpg', 'big']);
    await tx((db) => worldFeed.onBuilt(db, farm, t));
    expect((await run(ok))[0].media.filename).toBe('building.farm.jpg');
    await tx((db) => worldFeed.onBuilt(db, { ...farm, kind: 'manor' }, t, { claimed: true }));
    expect((await run(ok))[0].media.filename).toBe('building.manor.jpg');
    await tx((db) => worldFeed.onBuilt(db, { ...farm, kind: 'town_hall_town' }, t, { level: 2 }));
    expect((await run(ok))[0].media.filename).toBe('building.town_hall_town.jpg');
    await newPlayer();
    expect((await run(ok)).every((m) => !m.media)).toBe(true);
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

  // Страна на территории события (GDD §8.2.3, пожелание владельца 2026-12-15).
  async function territoryOf(houseId, n = 0) {
    const { rows: [t] } = await database.query(
      'SELECT * FROM territories WHERE NOT is_starter_zone AND owner_house_id IS NULL ORDER BY id OFFSET $1 LIMIT 1', [n]
    );
    if (houseId) await database.query('UPDATE territories SET owner_house_id = $2 WHERE id = $1', [t.id, houseId]);
    return t;
  }
  const rendered = async (lang) => (await feed()).filter((m) => m.payload.lang === lang).map((m) => renderFeed(m.payload).split('\n')[1]);

  test('страна: событие на земле страны с названием — « (страна «…»)» после территории; вассал — страна правителя; без названия и ничья — без приписки', async () => {
    const ruler = await newPlayer();
    const vassal = await newPlayer();
    const nameless = await newPlayer();
    await database.query("UPDATE houses SET name = 'Бульки', realm_name = 'Желейное <королевство>' WHERE id = $1", [ruler.house_id]);
    await database.query("UPDATE houses SET name = 'Тягучие', liege_house_id = $2 WHERE id = $1", [vassal.house_id, ruler.house_id]);
    await database.query("UPDATE houses SET name = 'Слизни' WHERE id = $1", [nameless.house_id]);
    const own = await territoryOf(ruler.house_id);
    const fief = await territoryOf(vassal.house_id);
    const plain = await territoryOf(nameless.house_id);
    const free = await territoryOf(null, 3);
    await database.query('DELETE FROM outbox');

    await tx((db) => worldFeed.onSiteStarted(db, { kind: 'smithy', house_id: ruler.house_id }, own));
    await tx((db) => worldFeed.onBuilt(db, { kind: 'smithy', house_id: vassal.house_id }, fief));
    await tx((db) => worldFeed.onSiteStarted(db, { kind: 'smithy', house_id: nameless.house_id }, plain));
    await tx((db) => worldFeed.onRaidSpawn(db, { territory: { ru: free.name_ru, en: free.name_en } }, 'pack_leader', 'berries', free.id));
    await tx((db) => worldFeed.onLandLost(db, free, vassal.house_id)); // земля уже ничья — страна потерявшего
    await tx((db) => worldFeed.onWarDeclared(db, { attacker_house_id: nameless.house_id, defender_house_id: vassal.house_id }, fief));

    const realmRu = ' (страна «Желейное &lt;королевство&gt;»)';
    const ru = await rendered('ru');
    expect(ru[0]).toContain(`в «${own.name_ru}»${realmRu}.`);
    expect(ru[1]).toContain(`В «${fief.name_ru}»${realmRu} достроена`);
    expect(ru[2]).toContain(`в «${plain.name_ru}».`);
    expect(ru[2]).not.toContain('страна');
    expect(ru[3]).toContain(`В «${free.name_ru}» кончился`);
    expect(ru[4]).toContain(`«${free.name_ru}»${realmRu} снова ничья`);
    expect(ru[5]).toContain(`цель — «${fief.name_ru}»${realmRu}.`);
    const en = await rendered('en');
    expect(en[0]).toContain(`in “${own.name_en}” (realm “Желейное &lt;королевство&gt;”).`);
    expect(en[2]).not.toContain('realm');
    for (const m of await feed()) assertTelegramHtml(renderFeed(m.payload), { parse_mode: 'HTML' });
  });

  test('/admin_chronicle: синтаксис; пример летописи о клетке выбранного слайма — со страной; в очередь ничего', async () => {
    const prevAdmins = process.env.ADMIN_IDS;
    const me = await newPlayer();
    const userId = nextUser;
    process.env.ADMIN_IDS = String(userId);
    const t = await territoryOf(me.house_id, 5);
    const { rows: [c] } = await database.query('SELECT q, r FROM cells WHERE territory_id = $1 LIMIT 1', [t.id]);
    await database.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [me.id, c.q, c.r]);
    await database.query('DELETE FROM outbox');
    const bot = createFakeBot();
    registerAdminHandlers(bot, { database });
    const ctx = createCtx(userId);
    const send = async (arg) => { ctx.match = arg; await bot.sendCommand(ctx, 'admin_chronicle'); return ctx.out.replies.at(-1).text; };
    expect(await send('x')).toContain('Синтаксис: /admin_chronicle');
    let text = await send('');
    expect(text).toContain('Пример летописи');
    expect(text).toContain('📜 <b>ЛЕТОПИСЬ · СТРОЙКА</b>');
    expect(text).toContain(`«Усадьба» в «${t.name_ru}».`); // страна без названия — без приписки
    await database.query("UPDATE houses SET realm_name = 'Студень' WHERE id = $1", [me.house_id]);
    text = await send('');
    expect(text).toContain(`в «${t.name_ru}» (страна «Студень»).`);
    // По id территории — слайм может стоять где угодно; ничья земля — без страны; нет такой — ответ.
    await database.query('UPDATE slimes SET q = 0, r = 0 WHERE id = $1', [me.id]);
    expect(await send(String(t.id))).toContain(`в «${t.name_ru}» (страна «Студень»).`);
    const free = await territoryOf(null, 7);
    text = await send(String(free.id));
    expect(text).toContain(`в «${free.name_ru}».`);
    expect(text).not.toContain('страна');
    expect(await send('999999')).toContain('Нет такой территории');
    expect(await feed()).toHaveLength(0);
    process.env.ADMIN_IDS = prevAdmins ?? '';
  });

  test('без настроенной группы — ничего не ставится, но «первое» запоминается', async () => {
    delete process.env.WORLD_FEED_CHAT_ID;
    const a = await newPlayer();
    expect(await feed()).toHaveLength(0);
    process.env.WORLD_FEED_CHAT_ID = '@AFKSlime';
    expect(await worldFeed.onNewHouse(database, a)).toBe(false);
  });
});
