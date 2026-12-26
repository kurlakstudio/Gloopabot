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

  test('босс: сообщение — с его картинкой в обе темы (одна загрузка); не вышло — текстом; старое сообщение без картинки — текстом', async () => {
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
    // Новый род — своя сцена; сообщение из очереди старой версии (без scene) — текстом.
    await newPlayer();
    expect((await run(ok))[0].media.filename).toMatch(/^scene\.new_house\./);
    await newPlayer();
    await database.query("UPDATE outbox SET payload = payload - 'scene' WHERE kind = 'feed'");
    expect((await run(ok)).every((m) => !m.media)).toBe(true);
  });

  test('у каждого события летописи — картинка, и она рисуется', async () => {
    const { drawScene } = require('../../src/services/feedScenes');
    const ru = require('../../src/locales/ru.json');
    const a = await newPlayer('Сценка');
    const b = await newPlayer('Рамка');
    await database.query('DELETE FROM world_firsts');
    await database.query('DELETE FROM outbox');
    const t = { id: null, name_ru: 'Луг', name_en: 'Meadow' };
    const names = { territory: { ru: 'Луг', en: 'Meadow' } };
    const war = { id: 900001, attacker_house_id: a.house_id, defender_house_id: b.house_id };
    const boss = { boss_key: 'old_oak', resource: 'wood', territory_id: null };
    const smithy = { kind: 'smithy', house_id: b.house_id };
    const f = worldFeed;
    for (const go of [
      (db) => f.onNewHouse(db, a), (db) => f.onNewSlime(db, a), (db) => f.onSkillMastered(db, a, 'fishing'), (db) => f.onSkillMastered(db, b, 'fishing'),
      (db) => f.onSkillProgress(db, a, 'cooking', { practice: 0 }, { practice: MILESTONES[0] }), (db) => f.onMonsterKilled(db, a, 'marsh_toad'), (db) => f.onCrafted(db, a, 'stone_axe'),
      (db) => f.onRaidSpawn(db, names, 'old_oak', 'wood'), (db) => f.onRaidDefeated(db, names, boss, null), (db) => f.onRaidDefeated(db, names, boss, a),
      (db) => f.onRuinsDungeon(db, t), (db) => f.onRuinsCleared(db, t, null), (db) => f.onRuinsCleared(db, t, a),
      (db) => f.onSiteStarted(db, smithy, t), (db) => f.onBuilt(db, smithy, t), (db) => f.onBuilt(db, { ...smithy, kind: 'manor' }, t, { claimed: true }),
      (db) => f.onBuilt(db, { ...smithy, kind: 'town_hall' }, t, { level: 1 }), (db) => f.onBuilt(db, { ...smithy, kind: 'town_hall_city' }, t, { level: 3 }), (db) => f.onLandLost(db, t, a.house_id), (db) => f.onLandBought(db, a.house_id, t, 'castle'), (db) => f.onBuildingNamed(db, smithy, t, 'Искра'),
      (db) => f.onLandRenamed(db, a.house_id, { ...t, kind: 'county' }, 'Омут'),
      async (db) => {
        await db.query('DELETE FROM titles');
        await db.query(`INSERT INTO titles (kind, unit_id, house_id, since) VALUES ('county', (SELECT min(id) FROM districts), $1, now()),
          ('duchy', (SELECT min(id) FROM regions), $1, now()), ('kingdom', (SELECT min(id) FROM biomes), $1, now())`, [a.house_id]);
        await f.announceTitles(db);
        await db.query('DELETE FROM titles');
      },
      (db) => f.onOath(db, a.house_id, b.house_id), (db) => f.onAlliance(db, a.house_id, b.house_id), (db) => f.onRealmNamed(db, a.house_id, 'Студень'),
      (db) => f.onWarDeclared(db, war, t), (db) => f.onSiege(db, war, a), ...['captured', 'knocked_out', 'peace', 'exhausted'].map((o) => (db) => f.onWarEnd(db, war, o)),
      (db) => f.onOutlaw(db, a, t), (db) => f.onHire(db, a, smithy, 'smith'), (db) => f.onFired(db, a, smithy, 'smith'), (db) => f.onQuit(db, a, smithy, 'smith'),
      (db) => f.onKnowledge(db, a.house_id, 'storage_1'), (db) => f.onSeason(db, 'autumn')
    ]) await tx(go);
    await database.query("UPDATE houses SET realm_name = 'Студень' WHERE id = $1", [a.house_id]);
    await tx((db) => f.onKnowledge(db, a.house_id, 'storage_1'));
    await database.query('UPDATE houses SET realm_name = NULL WHERE id = $1', [a.house_id]);
    const rows = (await feed()).filter((m) => m.payload.lang === 'ru').map((m) => m.payload);
    for (const p of rows) {
      expect([p.key, Boolean(p.boss || p.building || p.scene)]).toEqual([p.key, true]);
      if (p.scene) expect([p.key, Boolean(drawScene(p.scene))]).toEqual([p.key, true]);
    }
    expect([...new Set(rows.map((p) => p.key))].sort()).toEqual(Object.keys(ru.feed).map((k) => `feed.${k}`).sort());
    await database.query('DELETE FROM world_firsts');
  });

  test('увольнение и уход — только у чужого рода; за прогулы — с припиской; на картинке — работник и его здание', async () => {
    const a = await newPlayer('Уходяш');
    const b = await newPlayer('Хозяйчик');
    await database.query('DELETE FROM outbox');
    const mint = { kind: 'mint', house_id: b.house_id };
    expect(await tx((db) => worldFeed.onFired(db, b, mint, 'minter'))).toBe(false);
    expect(await tx((db) => worldFeed.onQuit(db, b, mint, 'minter'))).toBe(false);
    await tx((db) => worldFeed.onFired(db, a, mint, 'minter'));
    await tx((db) => worldFeed.onFired(db, a, mint, 'minter', { absent: true }));
    await tx((db) => worldFeed.onQuit(db, a, mint, 'minter'));
    const lines = (await feed()).filter((m) => m.payload.lang === 'ru').map((m) => renderFeed(m.payload).split('\n')[1]);
    expect(lines[0]).toContain('): должность — Чеканщик.');
    expect(lines[1]).toContain(') за прогулы: должность — Чеканщик.');
    expect(lines[2]).toContain('ушёл с работы у рода');
    expect((await feed())[0].payload.scene).toEqual({ type: 'fired', slime: { temperament: a.temperament || null }, building: 'mint' });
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
