// Интеграция: экран «Карта» картинкой окрестности (GDD §15.5) на PostgreSQL.
// Нужна DATABASE_URL_TEST (все таблицы в ней очищаются!). Без неё — пропуск.

const database = require('../../src/services/database');
const { applyMigrations } = require('../../scripts/migrate');
const { writeWorld } = require('../../scripts/generate-world');
const { generateMezhdurechye } = require('../../src/worldgen/generate');
const { createFakeClock } = require('../../src/sim/clock');
const { createMovementService } = require('../../src/services/movementService');
const { createActivityService } = require('../../src/services/activityService');
const { registerSlimeHandlers } = require('../../src/handlers/slime-handlers');
const { createMapPhotoService } = require('../../src/services/mapPhotoService');
const { createBiomeMapService } = require('../../src/services/biomeMapService');
const neighbourhood = require('../../src/repositories/neighbourhood');
const hex = require('../../src/sim/hex');
const land = require('../../src/repositories/land');
const players = require('../../src/repositories/players');
const world = require('../../src/repositories/world');
const { assertTelegramHtml } = require('../utils/telegram-html');
const { translate } = require('../../src/locales');

const TEST_DB = process.env.DATABASE_URL_TEST;
const describeDb = TEST_DB ? describe : describe.skip;

let hasCanvas = true;
try { require('canvas'); } catch (err) { hasCanvas = false; }

function createFakeBot() {
  const commands = {};
  const callbacks = [];
  const hears = new Map();
  return {
    command: (name, fn) => { commands[name] = fn; },
    hears: (text, fn) => { hears.set(text, fn); },
    callbackQuery: (pattern, fn) => { callbacks.push({ pattern, fn }); },
    on: () => {},
    async sendCommand(ctx, name) { await commands[name](ctx); },
    // Шаблон кнопки меню — строка или RegExp (значок со словом в режиме для незрячих).
    async sendHears(ctx, text) {
      ctx.message = { text };
      await [...hears.entries()].find(([k]) => (k instanceof RegExp ? k.test(text) : k === text))[1](ctx);
    },
    async sendCallback(ctx, data) {
      for (const { pattern, fn } of callbacks) {
        const match = typeof pattern === 'string' ? (pattern === data ? [data] : null) : data.match(pattern);
        if (match) { ctx.match = match; return fn(ctx); }
      }
      throw new Error(`Нет обработчика для ${data}`);
    }
  };
}

let fileSeq = 0;

/** ctx, который помнит, какое сообщение «под кнопкой» (текст или фото), как Telegram. */
function createCtx(userId, lang = 'ru') {
  const out = { log: [] };
  const photoMessage = (caption) => ({ message_id: 100 + fileSeq, caption, photo: [{ file_id: `f${++fileSeq}-s` }, { file_id: `f${fileSeq}` }] });
  const ctx = {
    from: { id: userId, first_name: 'Тест', username: `u${userId}` },
    lang,
    t: (key, params) => translate(lang, key, params),
    reply: async (text, extra) => { assertTelegramHtml(text, extra); out.log.push(['reply', text]); return { message_id: 1, text }; },
    editMessageText: async (text, extra) => { assertTelegramHtml(text, extra); out.log.push(['editText', text]); return { message_id: 1, text }; },
    replyWithPhoto: async (media, extra) => {
      assertTelegramHtml(extra.caption, extra);
      out.log.push(['photo', media, extra]);
      return photoMessage(extra.caption);
    },
    editMessageMedia: async (media, extra) => {
      if (ctx.failMedia) { const e = new Error(ctx.failMedia); ctx.failMedia = null; throw e; }
      out.log.push(['editMedia', media.media, { ...extra, caption: media.caption }]);
      return photoMessage(media.caption);
    },
    deleteMessage: async () => { out.log.push(['delete']); },
    answerCallbackQuery: async () => {},
    /** Нажатие кнопки под сообщением: текстовым или фото. */
    under(message) { ctx.callbackQuery = { message }; return ctx; },
    out
  };
  return ctx;
}

describeDb('экран «Карта» картинкой (PostgreSQL)', () => {
  let bot;
  let renderer;
  let mapPhoto;
  let movement;

  beforeAll(async () => {
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    await database.init(TEST_DB);
    await applyMigrations(database, { log: () => {} });
    await database.query(`TRUNCATE buildings, items, slime_skills, outbox, journal_entries, slimes, houses, scheduled_events,
      cells, territories, districts, regions, biomes RESTART IDENTITY CASCADE`);
    await database.query('DELETE FROM users');
    await database.transaction((db) => writeWorld(db, generateMezhdurechye()));
    world.resetTerrainCache();
    bot = createFakeBot();
    const clock = createFakeClock();
    movement = createMovementService({ database, clock });
    // Настоящий рендер, если canvas есть; иначе — заглушка-JPEG (проверяем поток сообщений).
    const real = require('../../src/services/mapRenderer');
    renderer = {
      isAvailable: () => true,
      assetsVersion: () => 'test',
      renderMapScene: jest.fn((scene) => (hasCanvas ? real.renderMapScene(scene) : Buffer.from([0xff, 0xd8])))
    };
    mapPhoto = createMapPhotoService({ renderer });
    registerSlimeHandlers(bot, {
      database,
      movement,
      activity: createActivityService({ database, clock }),
      mapPhoto,
      biomePhoto: createBiomeMapService()
    });
    await bot.sendCommand(createCtx(3001), 'start');
    await bot.sendCommand(createCtx(3002), 'start');
  });

  afterAll(async () => {
    await database.close();
  });

  async function slimeOf(userId) {
    return players.getSlime(database, (await players.getUser(database, userId)).selected_slime_id);
  }

  test('окрестность из БД: 19 клеток вокруг спавна, постройки и слаймы в радиусе', async () => {
    const me = await slimeOf(3001);
    const cells = await neighbourhood.listCellsAround(database, me.q, me.r, 2);
    expect(cells).toHaveLength(19);
    expect(cells.every((c) => c.terrain && c.region_key)).toBe(true);
    const slimes = await neighbourhood.listSlimesAround(database, me.q, me.r, 2);
    expect(slimes.map((s) => s.id).sort()).toEqual([me.id, (await slimeOf(3002)).id].sort());
    expect(slimes.every((s) => s.outlaw === false)).toBe(true);

    const cell = await world.getCellInfo(database, me.q, me.r);
    const b = await land.createBuilding(database, { territoryId: cell.territory_id, q: me.q + 1, r: me.r, kind: 'tavern', houseId: me.house_id });
    const far = await land.createBuilding(database, { territoryId: cell.territory_id, q: me.q + 3, r: me.r, kind: 'smithy', houseId: me.house_id });
    const around = await neighbourhood.listBuildingsAround(database, me.q, me.r, 2);
    expect(around.map((x) => x.id)).toEqual([b.id]);
    expect(around[0]).toMatchObject({ kind: 'tavern', status: 'site' });
    expect(around.map((x) => x.id)).not.toContain(far.id);   // за радиусом 2

    const info = await neighbourhood.territoriesInfo(database, cells.map((c) => c.territory_id));
    expect(Object.keys(info)).toContain(String(cell.territory_id));
    expect(info[cell.territory_id].counts).toBeTruthy();
  });

  test('цвета слаймов из БД: посторонний, союзник, преступник, враг в войне, своя страна (K4)', async () => {
    const { withRelations } = require('../../src/repositories/relations');
    const me = await slimeOf(3001);
    const other = await slimeOf(3002);
    const of = async (houseId, s) => (await withRelations(database, houseId, [s]))[0].relation;
    const brief = { id: other.id, house_id: other.house_id };
    expect(await of(me.house_id, me)).toBe('own');
    expect(await of(me.house_id, brief)).toBe('stranger');
    const pair = [me.house_id, other.house_id].sort((a, b) => a - b);
    await database.query('INSERT INTO alliances (a_house_id, b_house_id) VALUES ($1, $2)', pair);
    expect(await of(me.house_id, brief)).toBe('ally');
    await database.query("INSERT INTO outlaws (slime_id, until) VALUES ($1, now() + interval '1 day')", [other.id]);
    expect(await of(me.house_id, brief)).toBe('enemy');
    await database.query("UPDATE outlaws SET until = now() - interval '1 minute' WHERE slime_id = $1", [other.id]); // метка истекла
    expect(await of(me.house_id, brief)).toBe('ally');
    await database.query('DELETE FROM outlaws WHERE slime_id = $1', [other.id]);

    const { rows: [t] } = await database.query('SELECT id FROM territories LIMIT 1');
    const { rows: [war] } = await database.query(
      `INSERT INTO wars (attacker_house_id, defender_house_id, casus, target_territory_id, last_presence_at, started_at)
       VALUES ($1, $2, 'title', $3, now(), now()) RETURNING id`, [me.house_id, other.house_id, t.id]);
    await database.query("INSERT INTO war_participants (war_id, house_id, side, role) VALUES ($1, $2, 'attacker', 'main'), ($1, $3, 'defender', 'main')",
      [war.id, me.house_id, other.house_id]);
    expect(await of(me.house_id, brief)).toBe('enemy');
    expect(await of(other.house_id, { id: me.id, house_id: me.house_id })).toBe('enemy');
    const scene = await mapPhoto.sceneFor(database, me, 'ru');
    const assets = scene.tiles.flatMap((x) => x.objects).filter((o) => o.type === 'slime').map((o) => o.asset);
    expect(assets).toEqual(expect.arrayContaining([`slimes/own_${me.temperament}`, 'slimes/enemy']));
    await database.query("UPDATE wars SET status = 'ended' WHERE id = $1", [war.id]);
    await database.query('DELETE FROM alliances WHERE a_house_id = $1 AND b_house_id = $2', pair);
    expect(await of(me.house_id, brief)).toBe('stranger');
    await database.query('UPDATE houses SET liege_house_id = $1 WHERE id = $2', [me.house_id, other.house_id]);
    expect(await of(me.house_id, brief)).toBe('ally');
    await database.query('UPDATE houses SET liege_house_id = NULL WHERE id = $1', [other.house_id]);
    await database.query('DELETE FROM war_participants WHERE war_id = $1', [war.id]);
    await database.query('DELETE FROM wars WHERE id = $1', [war.id]);
  });

  test('сцена из БД: остров — 19 клеток, за ним — клетки фона-карты', async () => {
    const me = await slimeOf(3001);
    const scene = await mapPhoto.sceneFor(database, me, 'ru');
    expect(scene.tiles).toHaveLength(19);
    expect(scene.context.length).toBeGreaterThan(0);
    expect(scene.context.every((c) => hex.distance(me, c) > 2)).toBe(true);
  });

  test('сцена из БД: территория рода у слайма — его страна, граница с ничьей землёй', async () => {
    const me = await slimeOf(3001);
    // Слайм — на клетке вне стартовой зоны, рядом с другой территорией.
    const { rows: [cell] } = await database.query(
      `SELECT c.q, c.r, c.territory_id FROM cells c JOIN territories t ON t.id = c.territory_id
        WHERE NOT t.is_starter_zone AND EXISTS (SELECT 1 FROM cells n WHERE n.territory_id <> c.territory_id
          AND abs(n.q - c.q) + abs(n.r - c.r) + abs(n.q + n.r - c.q - c.r) = 2)
        ORDER BY c.q, c.r LIMIT 1`
    );
    await database.query('UPDATE territories SET owner_house_id = $1 WHERE id = $2', [me.house_id, cell.territory_id]);
    try {
      const scene = await mapPhoto.sceneFor(database, { ...me, q: cell.q, r: cell.r }, 'ru');
      const mine = scene.tiles.filter((t) => t.territoryId === cell.territory_id);
      expect(mine.every((t) => t.realm && t.realm.own && t.realm.rulerId === me.house_id)).toBe(true);
      expect(mine.some((t) => t.realmBorders.length > 0)).toBe(true);
      expect(scene.tiles.filter((t) => t.territoryId !== cell.territory_id).every((t) => !t.realm)).toBe(true);
      // Подпись страны за островом: realm_name, без него — «род «…»», у рода без имени — «безфамильный род».
      const house = (await database.query('SELECT name, realm_name FROM houses WHERE id = $1', [me.house_id])).rows[0];
      const name = house.realm_name || (house.name ? translate('ru', 'map.realm_house', { name: house.name }) : 'безфамильный род');
      expect(scene.realmLabels.map((l) => [l.text, l.own])).toEqual([[name, true]]);
    } finally {
      await database.query('UPDATE territories SET owner_house_id = NULL WHERE id = $1', [cell.territory_id]);
    }
  });

  test('🗺 — фото с подписью экрана карты и той же клавиатурой', async () => {
    const ctx = createCtx(3001);
    await bot.sendHears(ctx, '🗺');
    const photo = ctx.out.log.find((e) => e[0] === 'photo');
    expect(photo).toBeTruthy();
    expect(photo[2].caption).toContain('Срединные поля');
    expect(photo[2].caption.length).toBeLessThanOrEqual(1024);
    const kb = photo[2].reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
    expect(kb).toEqual(expect.arrayContaining(['s:mv:nw', 's:goto', 'm:map']));
  });

  test('«Обновить» под фото — замена фото; та же обстановка — file_id из кеша без рендера', async () => {
    const ctx = createCtx(3001);
    await bot.sendHears(ctx, '🗺');
    const sent = ctx.out.log.find((e) => e[0] === 'photo');
    const renders = renderer.renderMapScene.mock.calls.length;
    ctx.under({ photo: [{ file_id: 'x' }] });
    await bot.sendCallback(ctx, 'm:map');
    const edit = ctx.out.log.find((e) => e[0] === 'editMedia');
    expect(typeof edit[1]).toBe('string');   // file_id, а не новый файл
    expect(renderer.renderMapScene.mock.calls.length).toBe(renders);
    expect(edit[2].caption).toBe(sent[2].caption);
  });

  test('протухший file_id — рисуем заново', async () => {
    const ctx = createCtx(3001).under({ photo: [{ file_id: 'x' }] });
    await bot.sendCallback(ctx, 'm:map');   // file_id в кеше
    const renders = renderer.renderMapScene.mock.calls.length;
    ctx.failMedia = 'Bad Request: wrong file identifier/HTTP URL specified';
    ctx.out.log.length = 0;
    await bot.sendCallback(ctx, 'm:map');
    expect(renderer.renderMapScene.mock.calls.length).toBe(renders + 1);
    expect(typeof ctx.out.log.find((e) => e[0] === 'editMedia')[1]).not.toBe('string');
  });

  test('с текстового экрана на карту — текст удаляется, приходит фото; с карты на текст — наоборот', async () => {
    const ctx = createCtx(3001).under({ text: 'экран слайма' });
    await bot.sendCallback(ctx, 'm:map');
    expect(ctx.out.log.map((e) => e[0])).toEqual(['delete', 'photo']);
    ctx.out.log.length = 0;
    ctx.under({ photo: [{ file_id: 'x' }] });
    await bot.sendCallback(ctx, 'm:slime');
    expect(ctx.out.log.map((e) => e[0])).toEqual(['delete', 'reply']);
  });

  test('рендер упал — карта текстом, как раньше', async () => {
    renderer.renderMapScene.mockImplementationOnce(() => { throw new Error('boom'); });
    const ctx = createCtx(3002, 'en').under({ text: 'старый экран' });
    // В кеше этой обстановки на en ещё нет — будет рендер.
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await bot.sendCallback(ctx, 'm:map');
    console.error.mockRestore();
    expect(ctx.out.log.map((e) => e[0])).toEqual(['delete', 'reply']);
    expect(ctx.out.log[1][1]).toContain('Middle Fields');
  });

  test('сервис без картинки (нет canvas) — экран текстом через editMessageText', async () => {
    const off = createMapPhotoService({ renderer: { ...renderer, isAvailable: () => false } });
    const plain = createFakeBot();
    registerSlimeHandlers(plain, { database, movement: createMovementService({ database, clock: createFakeClock() }), mapPhoto: off });
    const ctx = createCtx(3001).under({ text: 'старый экран' });
    await plain.sendCallback(ctx, 'm:map');
    expect(ctx.out.log.map((e) => e[0])).toEqual(['editText']);
  });

  test('карта биома: кнопка на экране «Карта», фото всего биома с меткой, «Назад» — на карту', async () => {
    const ctx = createCtx(3001);
    await bot.sendHears(ctx, '🗺');
    const map = ctx.out.log.find((e) => e[0] === 'photo');
    expect(map[2].reply_markup.inline_keyboard.flat().map((b) => b.callback_data)).toContain('bm:o');

    ctx.out.log.length = 0;
    ctx.under({ photo: [{ file_id: 'map' }] });
    await bot.sendCallback(ctx, 'bm:o');
    const shown = ctx.out.log.find((e) => e[0] === 'editMedia' || e[0] === 'reply');
    const caption = shown[0] === 'editMedia' ? shown[2].caption : shown[1];
    expect(caption).toContain('Междуречье');
    expect(caption).toContain('карта биома');
    expect(caption).toContain('Срединные поля');   // регион спавна
    expect(caption).toContain('стартовая зона: там безопасно');
    if (hasCanvas) {
      expect(shown[0]).toBe('editMedia');
      expect(shown[2].reply_markup.inline_keyboard.flat().map((b) => b.callback_data)).toEqual(['m:map', 'bm:o']);
      // Та же клетка — file_id из кеша, без нового файла.
      ctx.out.log.length = 0;
      await bot.sendCallback(ctx, 'bm:o');
      expect(typeof ctx.out.log.find((e) => e[0] === 'editMedia')[1]).toBe('string');
    }

    // «Назад» под картой биома — снова окрестность (фото заменяется фото).
    ctx.out.log.length = 0;
    await bot.sendCallback(ctx, 'm:map');
    expect(ctx.out.log.some((e) => e[0] === 'editMedia')).toBe(true);
  });

  test('окрестность: идёт «Идти к…» — путь в сцене фото бота и новая картинка; сайт путь не получает (GDD §15.5)', async () => {
    const me = await slimeOf(3002);
    const idle = await mapPhoto.get(database, me, 'ru', { fresh: true });
    expect(renderer.renderMapScene.mock.calls.at(-1)[0].route).toBeUndefined();
    const cell = await world.getCellInfo(database, me.q, me.r);
    const far = (await world.listTerritoriesOfDistrict(database, cell.district_id)).find((t) => t.id !== cell.territory_id);
    await movement.startMove(me.id, await world.getTerritoryCenterCell(database, far.id));
    try {
      const moving = await slimeOf(3002);
      const shot = await mapPhoto.get(database, moving, 'ru', { fresh: true });
      const route = renderer.renderMapScene.mock.calls.at(-1)[0].route;
      expect(route.points.length).toBeGreaterThanOrEqual(2);
      expect(shot.signature).not.toBe(idle.signature);
      expect((await mapPhoto.sceneFor(database, moving, 'ru')).route).toBeUndefined();
    } finally {
      await movement.stop(me.id);
    }
  });

  test('карта биома: идёт «Идти к…» — в подписи маршрут до цели, без пути — строки нет', async () => {
    const me = await slimeOf(3002);
    const ctx = createCtx(3002);
    ctx.under({ photo: [{ file_id: 'map' }] });
    await bot.sendCallback(ctx, 'bm:o');
    const captionOf = () => {
      const e = ctx.out.log.filter((x) => x[0] === 'editMedia' || x[0] === 'reply').pop();
      return e[0] === 'editMedia' ? e[2].caption : e[1];
    };
    expect(captionOf()).not.toContain('Маршрут');

    const cell = await world.getCellInfo(database, me.q, me.r);
    const far = (await world.listTerritoriesOfDistrict(database, cell.district_id)).find((t) => t.id !== cell.territory_id);
    const target = await world.getTerritoryCenterCell(database, far.id);
    await movement.startMove(me.id, target);
    ctx.out.log.length = 0;
    await bot.sendCallback(ctx, 'bm:o');
    expect(captionOf()).toMatch(new RegExp(`Маршрут до «${far.name_ru}» — шагов: \\d+`));
    await movement.stop(me.id);
  });

  test('K6: чужие постройки — с отношением и флажком; своя и заброшенная — без; для незрячих — словами', async () => {
    const { withBuildingRelations } = require('../../src/repositories/relations');
    const me = await slimeOf(3001);
    const other = await slimeOf(3002);
    const of = async (b) => (await withBuildingRelations(database, me.house_id, [b]))[0].relation;
    expect(await of({ house_id: me.house_id, status: 'active' })).toBe('own');
    expect(await of({ house_id: other.house_id, status: 'active' })).toBe('stranger');
    expect(await of({ house_id: other.house_id, status: 'abandoned' })).toBeNull();
    expect(await of({ house_id: null, status: 'active' })).toBeNull();
    const pair = [me.house_id, other.house_id].sort((a, b) => a - b);
    await database.query('INSERT INTO alliances (a_house_id, b_house_id) VALUES ($1, $2)', pair);
    expect(await of({ house_id: other.house_id, status: 'active' })).toBe('ally');
    await database.query('DELETE FROM alliances WHERE a_house_id = $1 AND b_house_id = $2', pair);
    const { rows: [t] } = await database.query('SELECT territory_id FROM cells WHERE q = $1 AND r = $2', [me.q, me.r]);
    const { rows: [b] } = await database.query(
      "INSERT INTO buildings (kind, territory_id, q, r, house_id, status) VALUES ('hut', $1, $2, $3, $4, 'active') RETURNING id", [t.territory_id, me.q, me.r, other.house_id]);
    try {
      const flags = async () => (await mapPhoto.sceneFor(database, me, 'ru')).tiles.flatMap((x) => x.objects).filter((o) => o.type === 'building' && o.relation).map((o) => o.relation);
      expect(await flags()).toContain('stranger');
      await database.query('UPDATE buildings SET house_id = $2 WHERE id = $1', [b.id, me.house_id]);
      expect(await flags()).toEqual([]);
    } finally {
      await database.query('DELETE FROM buildings WHERE id = $1', [b.id]);
    }
  });

  test('карта биома: страна рода — заливка с названием; без названия — «безфамильный род»; для незрячих — строкой', async () => {
    const me = await slimeOf(3001);
    const other = await slimeOf(3002);
    // Земля рода — территория клетки слайма (вне стартовой зоны берём любую ничью), у соседа — другая.
    const { rows: free } = await database.query(
      'SELECT id FROM territories WHERE NOT is_starter_zone AND owner_house_id IS NULL ORDER BY id LIMIT 2'
    );
    await database.query('UPDATE territories SET owner_house_id = $1 WHERE id = $2', [me.house_id, free[0].id]);
    await database.query('UPDATE territories SET owner_house_id = $1 WHERE id = $2', [other.house_id, free[1].id]);
    await database.query("UPDATE houses SET realm_name = 'Капитошка' WHERE id = $1", [me.house_id]);
    await database.query('UPDATE houses SET name = NULL, realm_name = NULL WHERE id = $1', [other.house_id]);
    try {
      const service = createBiomeMapService();
      const list = await service.realms(database, me, 'ru');
      const mine = list.find((r) => r.own);
      const theirs = list.find((r) => !r.own);
      expect(mine.name).toBe('Капитошка');
      expect(mine.cells.length).toBeGreaterThan(0);
      // Без названия страны и имени рода — «безфамильный род» (GDD §3.7).
      expect(theirs.name).toBe('безфамильный род');
      // Цвет — от id правителя: тот же при каждом запросе.
      expect((await service.realms(database, me, 'ru')).find((r) => r.own).color.hex).toBe(mine.color.hex);

      // Подпись под картинкой — строка о раскраске стран.
      const ctx = createCtx(3001);
      ctx.under({ photo: [{ file_id: 'map' }] });
      await bot.sendCallback(ctx, 'bm:o');
      const e = ctx.out.log.filter((x) => x[0] === 'editMedia' || x[0] === 'reply').pop();
      const caption = e[0] === 'editMedia' ? e[2].caption : e[1];
      expect(caption).toContain(translate('ru', 'map.biome_realms'));
      // «Страна — род» (K6): у названной страны — род-правитель; у безымянной он уже назван.
      expect(mine.house).toBe(`род «${(await database.query('SELECT name FROM houses WHERE id = $1', [me.house_id])).rows[0].name}»`.replace('род «null»', 'безфамильный род'));
      expect(theirs.house).toBeNull();
      expect(caption).toContain('• «Капитошка» · правит ');
      expect(caption).toContain('• безфамильный род');

      // Режим для незрячих: страны словами — своя и чужая с направлением.
      const a11y = createCtx(3001);
      a11y.accessible = true;
      a11y.under({ text: 'map' });
      await bot.sendCallback(a11y, 'bm:o');
      const text = a11y.out.log.filter((x) => x[0] === 'editText' || x[0] === 'reply').pop()[1];
      expect(text).toContain('🏳 Страна «Капитошка»: твоя земля — ');
      expect(text).toContain('🏳 Страна «безфамильный род»: граничит — ');
    } finally {
      await database.query('UPDATE territories SET owner_house_id = NULL WHERE id = ANY($1)', [free.map((x) => x.id)]);
      await database.query('UPDATE houses SET realm_name = NULL WHERE id = $1', [me.house_id]);
    }
  });

  test('карта биома: постройки, стройки и слаймы рода — в подписи и на картинке', async () => {
    const me = await slimeOf(3001);
    const { rows } = await database.query(
      "SELECT status, count(*)::int AS n FROM buildings WHERE house_id = $1 AND upgrade_of IS NULL GROUP BY status", [me.house_id]
    );
    const n = (st) => rows.filter((x) => st.includes(x.status)).reduce((sum, x) => sum + x.n, 0);
    const ctx = createCtx(3001);
    ctx.under({ photo: [{ file_id: 'map' }] });
    await bot.sendCallback(ctx, 'bm:o');
    const e = ctx.out.log.filter((x) => x[0] === 'editMedia' || x[0] === 'reply').pop();
    const caption = e[0] === 'editMedia' ? e[2].caption : e[1];
    expect(n(['site'])).toBeGreaterThan(0);   // стройки рода из теста выше
    expect(caption).toContain(`Род на карте: постройки — ${n(['active', 'neglected'])}, стройки — ${n(['site'])}, слаймы — 0`);
  });

  test('карта района: кнопка на «Карте», своя картинка и кеш, словами для незрячих — чья земля вокруг (K2)', async () => {
    const me = await slimeOf(3001);
    const ctx = createCtx(3001);
    ctx.under({ photo: [{ file_id: 'map' }] });
    await bot.sendCallback(ctx, 'bm:d');
    const e = ctx.out.log.filter((x) => x[0] === 'editMedia' || x[0] === 'reply').pop();
    const cell = await world.getCellInfo(database, me.q, me.r);
    expect(e[0] === 'editMedia' ? e[2].caption : e[1]).toContain(`<b>${cell.district_ru}</b> — карта района`);
    const service = createBiomeMapService();
    const biome = await service.render(database, me, 'ru');
    if (biome) {
      const shot = await service.area.get(database, me, 'ru');
      expect(shot.signature).not.toBe(biome.signature);
      service.area.remember(shot.signature, { photo: [{ file_id: 'area' }] });
      expect(await service.area.get(database, me, 'ru')).toMatchObject({ media: 'area', cached: true });
      expect((await service.get(database, me, 'ru')).cached).toBe(false);
    }
    const around = await service.territoriesAround(database, me, 'ru');
    expect(around[0]).toMatchObject({ name: cell.territory_ru, steps: 0 });
    expect(around.every((x) => x.steps <= 6)).toBe(true);
    const a11y = createCtx(3001);
    a11y.accessible = true;
    a11y.under({ text: 'map' });
    await bot.sendCallback(a11y, 'bm:d');
    const text = a11y.out.log.filter((x) => x[0] === 'editText' || x[0] === 'reply').pop()[1];
    expect(text).toContain('Территории вокруг');
    expect(text).toContain(`• ${cell.territory_ru} — `);
  });

  test('карта района: рейд-боссы и стражи в кадре — на земле страны и за ней, ближайшие первыми; дальних нет (GDD §15.5)', async () => {
    const reserves = require('../../src/repositories/reserves');
    const me = await slimeOf(3001);
    const cell = await world.getCellInfo(database, me.q, me.r);
    const service = createBiomeMapService();
    const { rows: terr } = await database.query(
      `SELECT c.territory_id, min(abs(c.q - $1) + abs(c.r - $2)) AS d FROM cells c WHERE c.territory_id IS NOT NULL AND c.territory_id <> $3
        GROUP BY c.territory_id ORDER BY d, c.territory_id`, [me.q, me.r, cell.territory_id]);
    const neighbour = Number(terr[0].territory_id);
    const far = Number(terr.at(-1).territory_id);
    await database.query('UPDATE territories SET owner_house_id = $2 WHERE id = $1', [cell.territory_id, me.house_id]);
    const at = new Date();
    try {
      await reserves.spawnBoss(database, { territoryId: cell.territory_id, resource: 'game', bossKey: 'pack_leader_young', hp: 30, at });
      await reserves.spawnBoss(database, { territoryId: neighbour, resource: 'game', bossKey: 'pack_leader', hp: 90, at });
      await reserves.spawnBoss(database, { territoryId: far, resource: 'game', bossKey: 'pack_leader', hp: 77, at });
      const list = await service.bossesInArea(database, me, 'ru');
      expect(list.map((b) => b.territoryId)).toEqual(expect.arrayContaining([Number(cell.territory_id), neighbour]));
      expect(list.map((b) => b.territoryId)).not.toContain(far);
      expect(list.map((b) => b.steps)).toEqual([...list.map((b) => b.steps)].sort((a, b) => a - b));
      expect(list.every((b) => b.steps <= 9)).toBe(true);

      const ctx = createCtx(3001);
      ctx.under({ photo: [{ file_id: 'map' }] });
      await bot.sendCallback(ctx, 'bm:d');
      const e = ctx.out.log.filter((x) => x[0] === 'editMedia' || x[0] === 'reply').pop();
      const caption = e[0] === 'editMedia' ? e[2].caption : e[1];
      expect(caption).toContain('🐉 <b>Боссы рядом</b>:');
      expect(caption).toContain('• Молодой вожак · ❤️ 30/30 — ');
      expect(caption).toContain('• Вожак стаи · ❤️ 90/90 — ');
      expect(caption).not.toContain('77/77');
      // Картинка новая: боссы входят в подпись кеша.
      const shot = await service.area.get(database, me, 'ru');
      if (shot) {
        service.area.remember(shot.signature, { photo: [{ file_id: 'with-bosses' }] });
        await database.query('UPDATE raid_bosses SET defeated_at = now() WHERE defeated_at IS NULL');
        expect((await service.area.get(database, me, 'ru')).cached).toBe(false);
      }
      // Слой «Звери» — тоже со списком; для незрячих — текстом.
      await database.query('UPDATE raid_bosses SET defeated_at = NULL WHERE territory_id = $1', [neighbour]);
      const a11y = createCtx(3001);
      a11y.accessible = true;
      a11y.under({ text: 'map' });
      await bot.sendCallback(a11y, 'bm:z');
      expect(a11y.out.log.filter((x) => x[0] === 'editText' || x[0] === 'reply').pop()[1]).toContain('• Вожак стаи · ❤️ 90/90 — ');
    } finally {
      await database.query('UPDATE raid_bosses SET defeated_at = now() WHERE defeated_at IS NULL');
      await database.query('UPDATE territories SET owner_house_id = NULL WHERE id = $1', [cell.territory_id]);
    }
  });

  test('слой «Звери»: своя картинка, ближайшая клетка каждого вида; свой город без зверей, чужой не выдаётся (K3)', async () => {
    const combatSim = require('../../src/sim/combat');
    const me = await slimeOf(3001);
    const service = createBiomeMapService();
    const list = await service.beastsAround(database, me);
    const { rows } = await database.query(`SELECT c.q, c.r, c.terrain, t.is_starter_zone AS starter, g.key AS region_key
      FROM cells c JOIN territories t ON t.id = c.territory_id JOIN districts d ON d.id = t.district_id JOIN regions g ON g.id = d.region_id`);
    const hexSim = require('../../src/sim/hex');
    const expected = {};
    for (const c of rows) {
      const steps = hexSim.distance(me, c);
      if (steps > 6) continue;
      for (const k of combatSim.monstersAt({ terrain: c.terrain, isStarterZone: c.starter, regionKey: c.region_key, now: new Date() })) expected[k] = Math.min(expected[k] ?? 99, steps);
    }
    expect(Object.keys(expected).length).toBeGreaterThan(0);
    expect(Object.fromEntries(list.map((x) => [x.key, x.steps]))).toEqual(expected);
    const lands = await service.area.get(database, me, 'ru');
    if (lands) expect((await service.beasts.get(database, me, 'ru')).signature).not.toBe(lands.signature);

    // Ратуша на ближайшей клетке вида: своя — зверей там нет, чужая — ареал прежний.
    const first = list[0];
    const { rows: [cell] } = await database.query('SELECT territory_id FROM cells WHERE q = $1 AND r = $2', [first.q, first.r]);
    const { rows: [other] } = await database.query('SELECT id FROM houses WHERE id <> $1 LIMIT 1', [me.house_id]);
    const hall = async (houseId) => Number((await database.query(
      "INSERT INTO buildings (territory_id, q, r, kind, house_id, status) VALUES ($1, $2, $3, 'town_hall', $4, 'active') RETURNING id",
      [cell.territory_id, first.q, first.r, houseId])).rows[0].id);
    const at = async () => (await service.beastsAround(database, me)).find((x) => x.key === first.key);
    let id = await hall(other.id);
    expect(await at()).toMatchObject({ q: first.q, r: first.r });
    await database.query('DELETE FROM buildings WHERE id = $1', [id]);
    id = await hall(me.house_id);
    const moved = await at();
    expect(moved && moved.q === first.q && moved.r === first.r).toBeFalsy();
    await database.query('DELETE FROM buildings WHERE id = $1', [id]);

    for (const accessible of [false, true]) {
      const ctx = createCtx(3001);
      ctx.accessible = accessible;
      ctx.under(accessible ? { text: 'map' } : { photo: [{ file_id: 'map' }] });
      await bot.sendCallback(ctx, 'bm:z');
      const e = ctx.out.log.filter((x) => ['editMedia', 'editText', 'reply'].includes(x[0])).pop();
      const text = e[0] === 'editMedia' ? e[2].caption : e[1];
      expect(text).toContain('Кто водится рядом');
      expect(text).not.toContain('Территории вокруг');
      if (e[0] === 'editMedia') expect(e[2].reply_markup.inline_keyboard.flat().map((b) => b.callback_data)).toContain('bm:d'); // обратно к слою земель
    }
  });

  test('карта биома: земли титула — «держишь N из M» в подписи, на картинке и словами (K5)', async () => {
    const me = await slimeOf(3001);
    const { rows: terr } = await database.query(`SELECT t.id, t.district_id, t.owner_house_id FROM territories t
      WHERE NOT t.is_starter_zone AND t.district_id = (SELECT district_id FROM territories WHERE NOT is_starter_zone GROUP BY district_id HAVING count(*) >= 3 ORDER BY district_id LIMIT 1) ORDER BY t.id`);
    const service = createBiomeMapService();
    const before = (await service.render(database, me, 'ru'))?.signature;
    await database.query("INSERT INTO titles (kind, unit_id, house_id, since) VALUES ('county', $1, $2, now())", [terr[0].district_id, me.house_id]);
    await database.query('UPDATE territories SET owner_house_id = $2 WHERE id = $1', [terr[0].id, me.house_id]);
    try {
      const [land] = await service.titleLands(database, me, 'ru');
      expect(land).toMatchObject({ kind: 'county', total: terr.length });
      expect(land.held).toBeGreaterThanOrEqual(1);
      const line = translate('ru', 'map.biome_title_land', { name: land.name, held: land.held, total: land.total });
      for (const accessible of [false, true]) {
        const ctx = createCtx(3001);
        ctx.accessible = accessible;
        ctx.under(accessible ? { text: 'map' } : { photo: [{ file_id: 'map' }] });
        await bot.sendCallback(ctx, 'bm:o');
        const e = ctx.out.log.filter((x) => ['editMedia', 'editText', 'reply'].includes(x[0])).pop();
        expect([e[1], e[2]?.caption].filter((x) => typeof x === 'string').join('\n')).toContain(line);
      }
      if (before) expect((await service.render(database, me, 'ru')).signature).not.toBe(before);
    } finally {
      await database.query('DELETE FROM titles WHERE house_id = $1', [me.house_id]);
      await database.query('UPDATE territories SET owner_house_id = $2 WHERE id = $1', [terr[0].id, terr[0].owner_house_id]);
    }
  });

  test('карта биома: чужой титул — серебряный пунктир в подписи, чей — словами; свой в чужие не попадает', async () => {
    const me = await slimeOf(3001);
    const other = await slimeOf(3002);
    const { rows: [t] } = await database.query('SELECT district_id FROM territories WHERE NOT is_starter_zone ORDER BY id LIMIT 1');
    const service = createBiomeMapService();
    const before = (await service.render(database, me, 'ru'))?.signature;
    expect(await service.otherTitles(database, me, 'ru')).toEqual([]);
    await database.query("INSERT INTO titles (kind, unit_id, house_id, since) VALUES ('county', $1, $2, now())", [t.district_id, other.house_id]);
    try {
      const [land] = await service.otherTitles(database, me, 'ru');
      expect(land).toMatchObject({ kind: 'county', name: `${land.title} — ${land.house}` });
      expect(land.edges.length).toBeGreaterThan(5);
      expect(await service.titleLands(database, me, 'ru')).toEqual([]);
      expect(await service.otherTitles(database, other, 'ru')).toEqual([]);
      const texts = {};
      for (const accessible of [false, true]) {
        const ctx = createCtx(3001);
        ctx.accessible = accessible;
        ctx.under(accessible ? { text: 'map' } : { photo: [{ file_id: 'map' }] });
        await bot.sendCallback(ctx, 'bm:o');
        const e = ctx.out.log.filter((x) => ['editMedia', 'editText', 'reply'].includes(x[0])).pop();
        texts[accessible] = [e[1], e[2]?.caption].filter((x) => typeof x === 'string').join('\n');
      }
      expect(texts.false).toContain('Серебряный пунктир');
      expect(texts.false).not.toContain('Золотой пунктир');
      expect(texts.true).toContain(`👑 ${land.title} — ${land.house}: `);
      if (before) expect((await service.render(database, me, 'ru')).signature).not.toBe(before);
    } finally {
      await database.query('DELETE FROM titles WHERE house_id = $1', [other.house_id]);
    }
  });

  test('карта биома: маршрут АФК выбранного слайма — точки «Идти», дела у них, путь по клеткам; других слаймов не видно', async () => {
    const me = await slimeOf(3001);
    const other = await slimeOf(3002);
    const { rows: [terr] } = await database.query('SELECT id FROM territories WHERE NOT is_starter_zone ORDER BY id LIMIT 1');
    const behavior = { scenarios: [{ id: 's1', enabled: true, steps: [
      { type: 'go', target: { kind: 'territory', id: terr.id } },
      { type: 'gather', resource: 'berries', until: { kind: 'full' } },
      { type: 'go', target: { kind: 'starter' } },
      { type: 'hunt', until: { kind: 'wins', n: 1 } }
    ] }] };
    await database.query('UPDATE slimes SET afk = true, behavior = $2 WHERE id = ANY($1)', [[me.id, other.id], JSON.stringify(behavior)]);
    try {
      const service = createBiomeMapService();
      const routes = await service.afkRoutes(database, await slimeOf(3001));
      expect(routes).toHaveLength(1);
      expect(await service.afkRoutes(database, { ...(await slimeOf(3001)), afk: false })).toEqual([]); // выбран не он — маршрута нет (K1)
      const [r] = routes;
      const center = await world.getTerritoryCenterCell(database, terr.id);
      const spawn = await world.getSpawnCell(database);
      expect(r.name).toBe(me.name);
      expect(r.loop).toBe(true);
      expect(r.stops.map((st) => [st.q, st.r, st.acts.map((a) => a.asset)])).toEqual([
        [center.q, center.r, ['resources/berries']], [spawn.q, spawn.r, ['monsters/biter_hare']]
      ]);
      // Путь — соседние клетки от первой точки через вторую и обратно.
      expect(r.cells.length).toBeGreaterThan(2);
      for (let i = 1; i < r.cells.length; i++) expect(hex.distance(r.cells[i - 1], r.cells[i])).toBe(1);
      expect(r.cells[r.cells.length - 1]).toEqual({ q: center.q, r: center.r });

      // Подпись под картинкой — строка о маршрутах; картинка другая, чем без АФК.
      const ctx = createCtx(3001);
      ctx.under({ photo: [{ file_id: 'map' }] });
      await bot.sendCallback(ctx, 'bm:o');
      const e = ctx.out.log.filter((x) => x[0] === 'editMedia' || x[0] === 'reply').pop();
      expect(e[0] === 'editMedia' ? e[2].caption : e[1]).toContain(translate('ru', 'map.biome_afk'));

      // Для незрячих — словами: что делает и куда идти.
      const a11y = createCtx(3001);
      a11y.accessible = true;
      a11y.under({ text: 'map' });
      await bot.sendCallback(a11y, 'bm:o');
      const text = a11y.out.log.filter((x) => x[0] === 'editText' || x[0] === 'reply').pop()[1];
      expect(text).toContain(`🔁 ${me.name}: добывает ${translate('ru', 'item.berries')} — `);
      expect(text).toContain(' → охотится — ');
    } finally {
      await database.query("UPDATE slimes SET afk = false, behavior = '{}'::jsonb WHERE id = ANY($1)", [[me.id, other.id]]);
    }
    // Без АФК — ни маршрутов, ни строки.
    expect(await createBiomeMapService().afkRoutes(database, await slimeOf(3001))).toEqual([]);
  });
});
