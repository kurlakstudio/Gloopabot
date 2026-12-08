// Рендер картинки окрестности (canvas), обрезка подписи, кнопки под фото, сервис фото карты.

const os = require('os');
const fs = require('fs');
const path = require('path');
const { buildMapScene } = require('../../src/services/mapScene');
const { fitCaption } = require('../../src/utils/caption');
const { photoMessageMiddleware } = require('../../src/middlewares/photoMessage');

let hasCanvas = true;
try { require('canvas'); } catch (err) { hasCanvas = false; }
const testCanvas = hasCanvas ? test : test.skip;

const NOW = new Date('2026-06-10T12:00:00Z');

function sampleScene() {
  const terrains = ['meadow', 'grove', 'hill', 'field', 'river', 'marsh', 'mountain', 'sea', 'foothill', 'coast'];
  const cells = [];
  for (let q = -3; q <= 3; q++) {
    for (let r = -3; r <= 3; r++) {
      const terrain = terrains[Math.abs(q * 7 + r * 3) % terrains.length];
      const tid = ['river', 'mountain', 'sea'].includes(terrain) ? null : (q < 0 ? 1 : 2);
      cells.push({ q, r, terrain, territory_id: tid, territory_ru: tid === 1 ? 'Ивовый лог' : 'Сырой брод', region_key: 'center' });
    }
  }
  return buildMapScene({
    center: { q: 0, r: 0 }, self: { id: 1, house_id: 1 }, selfOutlaw: true, cells, lang: 'ru', now: NOW,
    buildings: [{ q: 1, r: 0, kind: 'town_hall', status: 'active', state: { level: 3 } }, { q: -1, r: 1, kind: 'smithy', status: 'neglected' }],
    slimes: [1, 2, 3, 4, 5].map((i) => ({ id: 10 + i, q: 0, r: 1, house_id: i % 2 ? 1 : 2 })),
    territories: {
      1: { counts: { grove: 3, hill: 2 }, reserves: [], bosses: [{ resource: 'wood', boss_key: 'old_oak_young', hp: 5, max_hp: 50 }] },
      2: { counts: { field: 3 }, reserves: [], bosses: [] }
    }
  });
}

const isJpeg = (buf) => Buffer.isBuffer(buf) && buf[0] === 0xff && buf[1] === 0xd8;

describe('mapRenderer', () => {
  testCanvas('рисует портретный JPEG 900×1200 с ассетами из репозитория', () => {
    const renderer = require('../../src/services/mapRenderer');
    const buf = renderer.renderMapScene(sampleScene());
    expect(isJpeg(buf)).toBe(true);
    expect(renderer.isAvailable()).toBe(true);
    const { loadImage } = require('canvas');
    return loadImage(buf).then((img) => {
      expect([img.width, img.height]).toEqual([900, 1200]);
      expect(img.height).toBeGreaterThan(img.width);
    });
  });

  testCanvas('каждый сезон и каждая погода рисуются (затопленная пойма весной тоже)', () => {
    const renderer = require('../../src/services/mapRenderer');
    for (const season of ['spring', 'summer', 'autumn', 'winter']) {
      for (const weather of ['clear', 'rain', 'storm', 'fog', 'heat', 'frost']) {
        const s = sampleScene();
        s.climate = { ...s.climate, season, weather };
        s.tiles[0].flooded = season === 'spring';
        expect(isJpeg(renderer.renderMapScene(s))).toBe(true);
      }
    }
  });

  testCanvas('без единого PNG — цветные заглушки, картинка всё равно есть', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'map-assets-'));
    jest.isolateModules(() => {
      const constants = require('../../src/constants/map-render');
      jest.doMock('../../src/constants/map-render', () => ({
        ...constants, MAP_RENDER: { ...constants.MAP_RENDER, assetsDir: empty }
      }));
      const renderer = require('../../src/services/mapRenderer');
      expect(renderer.assetsVersion()).toBe('0:0');
      expect(isJpeg(renderer.renderMapScene(sampleScene()))).toBe(true);
    });
    jest.dontMock('../../src/constants/map-render');
  });

  testCanvas('версия ассетов меняется, когда добавили PNG', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'map-assets-'));
    jest.isolateModules(() => {
      const constants = require('../../src/constants/map-render');
      jest.doMock('../../src/constants/map-render', () => ({
        ...constants, MAP_RENDER: { ...constants.MAP_RENDER, assetsDir: dir }
      }));
      const renderer = require('../../src/services/mapRenderer');
      const before = renderer.assetsVersion();
      fs.mkdirSync(path.join(dir, 'slimes'));
      fs.writeFileSync(path.join(dir, 'slimes', 'self.png'), Buffer.from('x'));
      expect(renderer.assetsVersion()).not.toBe(before);
    });
    jest.dontMock('../../src/constants/map-render');
  });

  test('без canvas — null, экран покажет текст', () => {
    const saved = process.env.DISABLE_CANVAS;
    process.env.DISABLE_CANVAS = 'true';
    jest.isolateModules(() => {
      const renderer = require('../../src/services/mapRenderer');
      expect(renderer.isAvailable()).toBe(false);
      expect(renderer.renderMapScene(sampleScene())).toBeNull();
    });
    if (saved === undefined) delete process.env.DISABLE_CANVAS;
    else process.env.DISABLE_CANVAS = saved;
  });
});

describe('fitCaption', () => {
  test('короткий текст не трогает', () => {
    expect(fitCaption('<b>Карта</b>\nстрока')).toBe('<b>Карта</b>\nстрока');
  });

  test('длинный — режет по строкам и ставит «…», не длиннее лимита', () => {
    const lines = Array.from({ length: 60 }, (_, i) => `<i>строка ${i} с текстом</i>`);
    const out = fitCaption(lines.join('\n'));
    expect(out.length).toBeLessThanOrEqual(1024);
    expect(out.endsWith('\n…')).toBe(true);
    expect(out.split('\n').slice(0, -1).every((l) => lines.includes(l))).toBe(true);
  });

  test('одна огромная строка — обрезается без незакрытого тега в хвосте', () => {
    const out = fitCaption(`${'а'.repeat(1030)}<b>x</b>`, 1024);
    expect(out.length).toBeLessThanOrEqual(1024);
    expect(out.endsWith('…')).toBe(true);
  });
});

describe('photoMessageMiddleware', () => {
  test('кнопка под фото: editMessageText → удалить фото и ответить текстом', async () => {
    const calls = [];
    const ctx = {
      callbackQuery: { message: { photo: [{ file_id: 'f' }] } },
      editMessageText: async () => calls.push('edit'),
      deleteMessage: async () => calls.push('delete'),
      reply: async (text, other) => { calls.push(['reply', text, other.reply_markup]); return { message_id: 2 }; }
    };
    await photoMessageMiddleware(ctx, async () => { await ctx.editMessageText('экран', { reply_markup: 'kb' }); });
    expect(calls).toEqual(['delete', ['reply', 'экран', 'kb']]);
  });

  test('удалить не вышло — ответ всё равно уходит', async () => {
    const calls = [];
    const ctx = {
      callbackQuery: { message: { photo: [{}] } },
      deleteMessage: async () => { throw new Error('message to delete not found'); },
      reply: async (text) => calls.push(text)
    };
    await photoMessageMiddleware(ctx, () => ctx.editMessageText('экран'));
    expect(calls).toEqual(['экран']);
  });

  test('текстовое сообщение — editMessageText как был', async () => {
    const original = jest.fn();
    const ctx = { callbackQuery: { message: { text: 'x' } }, editMessageText: original };
    await photoMessageMiddleware(ctx, () => ctx.editMessageText('y'));
    expect(original).toHaveBeenCalledWith('y');
  });
});

describe('mapPhotoService', () => {
  const neighbourhood = require('../../src/repositories/neighbourhood');
  const { createMapPhotoService } = require('../../src/services/mapPhotoService');

  beforeEach(() => {
    jest.spyOn(neighbourhood, 'listCellsAround').mockResolvedValue([
      { q: 0, r: 0, terrain: 'meadow', territory_id: 1, territory_ru: 'Луг', territory_en: 'Lea' }
    ]);
    jest.spyOn(neighbourhood, 'listBuildingsAround').mockResolvedValue([]);
    jest.spyOn(neighbourhood, 'listSlimesAround').mockResolvedValue([{ id: 1, q: 0, r: 0, house_id: 1, outlaw: false }]);
    jest.spyOn(neighbourhood, 'territoriesInfo').mockResolvedValue({ 1: { counts: { meadow: 1 }, reserves: [], bosses: [] } });
  });
  afterEach(() => jest.restoreAllMocks());

  function fakeRenderer() {
    return { isAvailable: () => true, assetsVersion: () => 'v1', renderMapScene: jest.fn(() => Buffer.from([0xff, 0xd8])) };
  }

  test('первый показ — рендер; после отправки — file_id из кеша без рендера', async () => {
    const renderer = fakeRenderer();
    const svc = createMapPhotoService({ renderer, now: () => NOW });
    const slime = { id: 1, house_id: 1, q: 0, r: 0 };
    const first = await svc.get(null, slime, 'ru');
    expect(first.cached).toBe(false);
    expect(renderer.renderMapScene).toHaveBeenCalledTimes(1);
    svc.remember(first.signature, { photo: [{ file_id: 'small' }, { file_id: 'big' }] });
    const second = await svc.get(null, slime, 'ru');
    expect(second).toMatchObject({ media: 'big', cached: true, signature: first.signature });
    expect(renderer.renderMapScene).toHaveBeenCalledTimes(1);
    // Другой язык — другие подписи территорий, другая картинка.
    expect((await svc.get(null, slime, 'en')).cached).toBe(false);
    // fresh — мимо кеша (протухший file_id).
    expect((await svc.get(null, slime, 'ru', { fresh: true })).cached).toBe(false);
    svc.forget(first.signature);
    expect((await svc.get(null, slime, 'ru')).cached).toBe(false);
  });

  test('canvas нет — null', async () => {
    const svc = createMapPhotoService({ renderer: { ...fakeRenderer(), isAvailable: () => false } });
    expect(await svc.get(null, { id: 1, q: 0, r: 0 }, 'ru')).toBeNull();
  });
});

describe('mapAtmosphere.recolorPixels', () => {
  const { recolorPixels } = require('../../src/services/mapAtmosphere');
  const { SEASON_LOOK } = require('../../src/constants/map-render');
  const px = (r, g, b, a = 255) => new Uint8ClampedArray([r, g, b, a]);

  test('осень: зелень уходит в рыжий, красный канал растёт', () => {
    const d = recolorPixels(px(60, 170, 60), SEASON_LOOK.autumn);
    expect(d[0]).toBeGreaterThan(d[1]);
  });

  test('зима: зелень тусклее (насыщенность ниже)', () => {
    const d = recolorPixels(px(60, 170, 60), SEASON_LOOK.winter);
    const spread = (a) => Math.max(a[0], a[1], a[2]) - Math.min(a[0], a[1], a[2]);
    expect(spread(d)).toBeLessThan(110);
  });

  test('прозрачные, серые и не зелёные пиксели не трогает', () => {
    expect([...recolorPixels(px(60, 170, 60, 0), SEASON_LOOK.autumn)]).toEqual([60, 170, 60, 0]);
    expect([...recolorPixels(px(128, 128, 128), SEASON_LOOK.autumn)]).toEqual([128, 128, 128, 255]);
    const blue = recolorPixels(px(40, 110, 220), SEASON_LOOK.autumn);
    expect(blue[2]).toBeGreaterThan(blue[0]);   // вода остаётся синей
  });

  test('без сезона — без изменений', () => {
    expect([...recolorPixels(px(60, 170, 60), null)]).toEqual([60, 170, 60, 255]);
  });
});
