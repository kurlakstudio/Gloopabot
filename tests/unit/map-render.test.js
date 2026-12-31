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
  testCanvas('рисует JPEG почти квадратный (900×860) с ассетами из репозитория', () => {
    const renderer = require('../../src/services/mapRenderer');
    const buf = renderer.renderMapScene(sampleScene());
    expect(isJpeg(buf)).toBe(true);
    expect(renderer.isAvailable()).toBe(true);
    const { loadImage } = require('canvas');
    return loadImage(buf).then((img) => {
      expect([img.width, img.height]).toEqual([900, 860]);
    });
  });

  testCanvas('путь слайма по окрестности — пунктир, стрелки и флажок рисуются (GDD §15.5)', () => {
    const renderer = require('../../src/services/mapRenderer');
    const s = sampleScene();
    const withRoute = { ...s, route: { points: [{ x: 450, y: 400 }, { x: 550, y: 400 }, { x: 650, y: 400 }], target: true, exit: false } };
    const out = { ...s, route: { points: [{ x: 450, y: 400 }, { x: 520, y: 400 }], target: false, exit: true } };
    expect(isJpeg(renderer.renderMapScene(withRoute))).toBe(true);
    expect(isJpeg(renderer.renderMapScene(out))).toBe(true);
    expect(renderer.renderMapScene(withRoute).equals(renderer.renderMapScene(s))).toBe(false);
  });

  test('координаты клетки — «x, y» игрока с обводкой у заднего края клетки', () => {
    const { drawCoords } = require('../../src/services/mapRenderer');
    const { MAP_RENDER, COORDS } = require('../../src/constants/map-render');
    const calls = [];
    const ctx = {
      strokeText: (text, x, y) => calls.push(['stroke', text, x, y]),
      fillText: (text, x, y) => calls.push(['fill', text, x, y])
    };
    drawCoords(ctx, { q: -2, r: 9, x: 300, y: 400 });
    const y = 400 - MAP_RENDER.hexSize * MAP_RENDER.squash * COORDS.rise;
    // Подпись — координаты игрока «x, y» (sim/coords), не осевые q, r.
    const label = require('../../src/sim/coords').text({ q: -2, r: 9 });
    expect(label).not.toBe('-2, 9');
    // Сначала обводка, поверх — заливка, в одной точке.
    expect(calls).toEqual([['stroke', label, 300, y], ['fill', label, 300, y]]);
    expect(ctx.lineWidth).toBe(COORDS.outline);
  });

  testCanvas('повторный кадр той же сцены такой же, как первый (узоры не портятся между кадрами)', async () => {
    // Регрессия: CanvasPattern из кеша между кадрами (после паузы) рисовал мусор — со второго кадра
    // клетки темнели, текстур не было. Теперь между кадрами кешируется холст, узор — заново.
    const renderer = require('../../src/services/mapRenderer');
    const { loadImage, createCanvas } = require('canvas');
    const pixel = async (buf, x, y) => {
      const im = await loadImage(buf);
      const c = createCanvas(im.width, im.height);
      const k = c.getContext('2d');
      k.drawImage(im, 0, 0);
      return [...k.getImageData(x, y, 1, 1).data];
    };
    const scene = () => {
      const s = sampleScene();
      s.climate = { ...s.climate, season: 'spring', weather: 'rain' };
      for (const t of s.tiles) t.flooded = t.terrain === 'meadow';
      return s;
    };
    const points = scene().tiles.map((t) => [Math.round(t.x + 20), Math.round(t.y + 12)]);
    const sample = async (buf) => Promise.all(points.map(([x, y]) => pixel(buf, x, y)));
    // Пауза между кадрами — как в живом боте: без неё баг не проявлялся.
    const pause = () => new Promise((resolve) => setTimeout(resolve, 200));
    const first = await sample(renderer.renderMapScene(scene()));
    await pause();
    const second = await sample(renderer.renderMapScene(scene()));
    await pause();
    const third = await sample(renderer.renderMapScene(scene()));
    const diff = (a, b) => a.reduce((sum, p, i) => sum + Math.abs(p[0] - b[i][0]) + Math.abs(p[1] - b[i][1]) + Math.abs(p[2] - b[i][2]), 0) / a.length;
    expect(diff(first, second)).toBeLessThan(6);
    expect(diff(first, third)).toBeLessThan(6);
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

  testCanvas('монстр и постройка выделены контуром по силуэту: монстр — тёмно-красный, босс и редкий — со свечением, постройка — тёмно-коричневый', () => {
    const renderer = require('../../src/services/mapRenderer');
    const { MONSTER_LOOK } = require('../../src/constants/map-render');
    const { createCanvas } = require('canvas');
    expect(renderer.monsterLook({ type: 'monster' })).toBe('monster');
    expect(renderer.monsterLook({ type: 'boss' })).toBe('boss');
    expect(renderer.monsterLook({ type: 'monster', rare: true })).toBe('rare');
    // Спрайт: белый квадрат 20×20 посреди прозрачного холста 40×40.
    const img = createCanvas(40, 40);
    const g = img.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(10, 10, 20, 20);
    const px = (sp, x, y) => [...sp.canvas.getContext('2d').getImageData(x, y, 1, 1).data];
    const sp = renderer.outlinedSprite(img, 'test/square', 40, 'monster');
    expect(sp.canvas.width).toBe(40 + sp.pad * 2);
    // В шаге слева от квадрата — контур цвета MONSTER_LOOK.monster.outline (#7d1712), сам квадрат — белый.
    const edge = px(sp, sp.pad + 9, sp.pad + 20);
    expect(edge[3]).toBe(255);
    expect(edge[0]).toBeGreaterThan(100);
    expect(edge[1]).toBeLessThan(50);
    expect(px(sp, sp.pad + 20, sp.pad + 20)).toEqual([255, 255, 255, 255]);
    // Далеко от квадрата — пусто (у обычного монстра нет свечения).
    expect(px(sp, 1, 1)[3]).toBe(0);
    // Босс и редкий светятся: за контуром — полупрозрачное свечение.
    for (const look of ['boss', 'rare']) {
      const s2 = renderer.outlinedSprite(img, 'test/square', 40, look);
      const glow = px(s2, s2.pad + 10 - Math.ceil(MONSTER_LOOK[look].width) - 4, s2.pad + 20);
      expect(glow[3]).toBeGreaterThan(0);
    }
    // Постройка — тёмно-коричневый контур (не красный, как у монстра).
    const b = renderer.outlinedSprite(img, 'test/square', 40, 'building');
    const be = px(b, b.pad + 9, b.pad + 20);
    expect(be[3]).toBe(255);
    expect(Math.max(be[0], be[1], be[2])).toBeLessThan(80);
    // И в целой сцене: монстр, босс и редкий рисуются.
    const s = sampleScene();
    const tile = s.tiles.find((t) => t.objects.length === 0) || s.tiles[0];
    s.rows[0].objects.push({ type: 'monster', asset: 'monsters/coin_golem', size: 55, rare: true, x: tile.x, y: tile.y });
    expect(isJpeg(renderer.renderMapScene(s))).toBe(true);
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
    jest.spyOn(require('../../src/repositories/roads'), 'listAround').mockResolvedValue([]);
    jest.spyOn(require('../../src/repositories/roads'), 'listBuildersAround').mockResolvedValue([]);
    jest.spyOn(neighbourhood, 'listSlimesAround').mockResolvedValue([{ id: 1, q: 0, r: 0, house_id: 1, outlaw: false }]);
    jest.spyOn(neighbourhood, 'territoriesInfo').mockResolvedValue({ 1: { counts: { meadow: 1 }, reserves: [], bosses: [] } });
    jest.spyOn(require('../../src/repositories/world'), 'listRealmOwnership').mockResolvedValue({ territories: [], houses: [] });
    jest.spyOn(require('../../src/repositories/realm'), 'titlesOf').mockResolvedValue([]);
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

describe('ассеты карты', () => {
  test('у каждой постройки из BUILDINGS есть PNG buildings/<key>.png (и стройка, руины, запустение)', () => {
    const { BUILDINGS } = require('../../src/constants/buildings');
    const { MAP_RENDER } = require('../../src/constants/map-render');
    const missing = [...Object.keys(BUILDINGS), '_site', '_ruins', '_neglected']
      .filter((key) => !fs.existsSync(path.join(MAP_RENDER.assetsDir, 'buildings', `${key}.png`)));
    expect(missing).toEqual([]);
  });

  test('у каждого монстра из MONSTERS есть PNG monsters/<key>.png (вожак стаи, боссы, страж руин)', () => {
    const { MONSTERS } = require('../../src/constants/monsters');
    const { MAP_RENDER } = require('../../src/constants/map-render');
    const missing = [...Object.keys(MONSTERS), 'pack_leader', 'pack_leader_young']
      .filter((key) => !fs.existsSync(path.join(MAP_RENDER.assetsDir, 'monsters', `${key}.png`)));
    expect(missing).toEqual([]);
  });

  test('у каждой постройки (кроме улучшений ратуши) есть своя стройка buildings/site/<key>.png', () => {
    const { BUILDINGS } = require('../../src/constants/buildings');
    const { MAP_RENDER } = require('../../src/constants/map-render');
    const missing = Object.keys(BUILDINGS).filter((key) => !BUILDINGS[key].upgradeOf)
      .filter((key) => !fs.existsSync(path.join(MAP_RENDER.assetsDir, 'buildings', 'site', `${key}.png`)));
    expect(missing).toEqual([]);
  });

  test('у каждой постройки (и каждого размера ратуши) есть свои руины buildings/ruins/<key>.png', () => {
    const { BUILDINGS } = require('../../src/constants/buildings');
    const { MAP_RENDER } = require('../../src/constants/map-render');
    const missing = Object.keys(BUILDINGS)
      .filter((key) => !fs.existsSync(path.join(MAP_RENDER.assetsDir, 'buildings', 'ruins', `${key}.png`)));
    expect(missing).toEqual([]);
  });

  testCanvas('стройка без своей картинки рисуется общими лесами _site', () => {
    const renderer = require('../../src/services/mapRenderer');
    const s = sampleScene();
    const t = s.tiles.find((x) => x.objects.some((o) => o.type === 'building')) || s.tiles[0];
    s.rows.forEach((row) => row.objects.forEach((o) => {
      if (o.type === 'building') { o.asset = 'buildings/site/__none__'; o.fallbackAsset = 'buildings/_site'; }
    }));
    expect(isJpeg(renderer.renderMapScene(s))).toBe(true);
    expect(t).toBeTruthy();
  });
});

describe('shadowProjection (тени объектов, как на ферме)', () => {
  testCanvas('тень — силуэт, уложенный вправо-назад от точки контакта, на холсте вдвое шире', () => {
    const { createCanvas } = require('canvas');
    const { projectShadow, contentBottom } = require('../../src/services/shadowProjection');
    // Объект — столбик 20×80 по центру холста 100×100, контакт с землёй на y = 90.
    const img = createCanvas(100, 100);
    const c = img.getContext('2d');
    c.fillStyle = '#ff0000';
    c.fillRect(40, 10, 20, 80);
    expect(contentBottom(img, 100, 100)).toBe(90);
    const { canvas, bottom } = projectShadow(require('canvas'), img, { shear: 0.9, flatten: 0.5, blur: 0 }, 100);
    expect(canvas.width).toBe(200);
    expect(bottom).toBeCloseTo(0.9);
    const d = canvas.getContext('2d').getImageData(0, 0, 200, 100).data;
    const alphaAt = (x, y) => d[(y * 200 + x) * 4 + 3];
    // Верх столбика ушёл вправо (shear) и опустился к земле (flatten): тёмный пиксель справа выше контакта.
    let right = 0;
    for (let x = 100; x < 200; x++) for (let y = 0; y < 100; y++) if (alphaAt(x, y) > 0) right++;
    expect(right).toBeGreaterThan(0);
    for (let x = 0; x < 200; x++) for (let y = 0; y < 40; y++) expect(alphaAt(x, y)).toBe(0);   // тень у земли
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

describe('карта биома', () => {
  const biomeMap = require('../../src/services/biomeMap');
  const hex = require('../../src/sim/hex');

  /** Мини-биом: 2 региона (q < 0 и q ≥ 0), в каждом — 2 района (по r), море по краю r = 4. */
  function biomeCells() {
    const cells = [];
    for (let q = -6; q <= 6; q++) {
      for (let r = -4; r <= 4; r++) {
        const sea = r === 4;
        const region = q < 0 ? 1 : 2;
        cells.push({
          q, r, terrain: sea ? 'sea' : (q === 0 ? 'mountain' : 'meadow'),
          district_id: sea ? null : region * 10 + (r < 0 ? 1 : 2), region_id: sea ? null : region,
          region_ru: sea ? null : `Регион ${region}`, region_en: sea ? null : `Region ${region}`,
          biome_ru: 'Междуречье', biome_en: 'Interfluve'
        });
      }
    }
    return cells;
  }

  test('раскладка: весь биом в ширину листа, границы регионов и районов, край мира, подписи', () => {
    const cells = biomeCells();
    const L = biomeMap.buildBiomeLayout(cells, 'ru');
    expect(L.cells).toHaveLength(cells.length);
    expect(L.title).toBe('Междуречье');
    const half = (L.size * Math.sqrt(3)) / 2;   // полуширина гекса с острой вершиной
    expect(Math.min(...L.cells.map((c) => c.x)) - half).toBeCloseTo(biomeMap.BIOME_MAP.pad, 5);
    expect(Math.max(...L.cells.map((c) => c.x)) + half).toBeCloseTo(L.width - biomeMap.BIOME_MAP.pad, 5);
    expect(Math.max(...L.cells.map((c) => c.y))).toBeLessThan(L.height);
    expect(L.regionEdges.length).toBeGreaterThan(0);     // q = -1 | 0
    expect(L.districtEdges.length).toBeGreaterThan(0);   // r = -1 | 0
    expect(L.coastEdges.length).toBeGreaterThan(0);      // край мира
    expect(L.labels.map((l) => l.text).sort()).toEqual(['Регион 1', 'Регион 2']);
    expect(biomeMap.buildBiomeLayout(cells, 'en').labels.map((l) => l.text).sort()).toEqual(['Region 1', 'Region 2']);
    // Подпись региона стоит на клетке своего региона.
    for (const l of L.labels) {
      const c = L.cells.find((t) => t.x === l.x && t.y === l.y);
      expect(c.regionId).toBe(l.regionId);
    }
    expect(biomeMap.cellPoint(L, 0, 0)).toEqual(expect.objectContaining({ x: expect.any(Number) }));
    expect(biomeMap.cellPoint(L, 99, 99)).toBeNull();
    expect(hex.distance({ q: 0, r: 0 }, { q: 2, r: 0 })).toBe(2);
  });

  testCanvas('основа и метка рисуются; сервис кеширует file_id и знает название биома', async () => {
    const world = require('../../src/repositories/world');
    jest.spyOn(world, 'listBiomeCells').mockResolvedValue(biomeCells());
    jest.spyOn(world, 'listRealmOwnership').mockResolvedValue({ territories: [], houses: [] });
    jest.spyOn(require('../../src/repositories/realm'), 'titlesOf').mockResolvedValue([]);
    const { createBiomeMapService } = require('../../src/services/biomeMapService');
    const svc = createBiomeMapService();
    const slime = { id: 1, q: 1, r: 1 };
    const first = await svc.get(null, slime, 'ru');
    expect(first.cached).toBe(false);
    expect(isJpeg(first.media.fileData)).toBe(true);
    svc.remember(first.signature, { photo: [{ file_id: 's' }, { file_id: 'big' }] });
    expect(await svc.get(null, slime, 'ru')).toMatchObject({ media: 'big', cached: true });
    expect((await svc.get(null, { ...slime, q: 2 }, 'ru')).cached).toBe(false);   // слайм ушёл — новая метка
    expect(await svc.biomeName(null, 'en')).toBe('Interfluve');
    jest.restoreAllMocks();
  });

  test('стартовая зона: граница по краю её клеток, плашка со щитом над зоной, подпись региона не под плашкой', () => {
    const cells = biomeCells().map((c) => ({ ...c, starter: c.region_id === 2 && c.q <= 2 && c.r >= -1 && c.r <= 1 }));
    const L = biomeMap.buildBiomeLayout(cells, 'ru', { starterLabel: 'Стартовая зона — безопасно' });
    const zone = L.cells.filter((c) => c.starter);
    expect(zone.length).toBeGreaterThan(3);
    expect(L.starterEdges.length).toBeGreaterThan(0);
    expect(L.starter.text).toBe('Стартовая зона — безопасно');
    expect(L.starter.y).toBeLessThan(Math.min(...zone.map((c) => c.y)));   // над зоной
    for (const l of L.labels) expect(Math.abs(l.y - L.starter.y) >= 34 || Math.abs(l.x - L.starter.x) >= 160).toBe(true);
    // Без стартовой зоны — ни границы, ни плашки.
    const none = biomeMap.buildBiomeLayout(biomeCells(), 'ru');
    expect(none.starterEdges).toEqual([]);
    expect(none.starter).toBeNull();
  });

  test('страны: правитель с вассалами — одна страна; ничья земля и стартовая зона — не страна; цвет стабилен', () => {
    // Территория = район (district_id); стартовая зона — клетки района 11 с r = -4.
    const cells = biomeCells().map((c) => ({ ...c, territory_id: c.district_id, starter: c.district_id === 11 && c.r === -4 }));
    const L = biomeMap.buildBiomeLayout(cells, 'ru');
    const territories = [
      { id: 11, owner_house_id: 1 },  // правитель
      { id: 12, owner_house_id: 2 },  // его вассал — та же страна
      { id: 21, owner_house_id: 5 }   // чужая страна; район 22 — ничей
    ];
    const houses = [
      { id: 1, liege_house_id: null, realm_name: 'Капитошка' },
      { id: 2, liege_house_id: 1, name: 'Вассалы' },
      { id: 5, liege_house_id: null, name: 'Буль' }
    ];
    const nameOf = (h) => h.realm_name || `род «${h.name}»`;
    const realms = biomeMap.buildRealms(L, { territories, houses }, 2, nameOf);
    expect(realms.map((r) => [r.rulerId, r.name, r.own])).toEqual([[5, 'род «Буль»', false], [1, 'Капитошка', true]]);
    const mine = realms.find((r) => r.own);
    // Земля страны — районы 11 и 12 без клеток стартовой зоны.
    const expected = L.cells.filter((c) => [11, 12].includes(c.districtId) && !c.starter);
    expect(mine.cells).toHaveLength(expected.length);
    expect(mine.cells.some((c) => c.starter)).toBe(false);
    expect(realms.flatMap((r) => r.cells).some((c) => c.districtId === 22)).toBe(false);
    // Граница — только по краю страны: ребро между районами 11 и 12 внутри неё не рисуется.
    expect(mine.edges.length).toBeGreaterThan(0);
    expect(mine.edges.length).toBeLessThan(mine.cells.length * 6);
    expect(mine.label).toEqual(expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }));
    // Цвет — от id правителя: одинаков при каждом расчёте, у разных стран — разный, не красный.
    expect(biomeMap.realmColor(1)).toEqual(expect.objectContaining({ hex: mine.color.hex }));
    expect(biomeMap.buildRealms(L, { territories, houses }, 2, nameOf).find((r) => r.own).color.hex).toBe(mine.color.hex);
    expect(realms[0].color.hex).not.toBe(mine.color.hex);
    for (const c of biomeMap.REALM_LOOK.palette) {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
      expect(b).toBeGreaterThan(g); // фиолетовые и синие: не зелень, не песок
    }
    // Чужой род смотрит — своя у него другая.
    expect(biomeMap.buildRealms(L, { territories, houses }, 5, nameOf).find((r) => r.own).rulerId).toBe(5);
    // Нет владельцев — стран нет.
    expect(biomeMap.buildRealms(L, { territories: [], houses }, 1, nameOf)).toEqual([]);
  });

  testCanvas('страны рисуются поверх основы: своя заливка заметнее чужой', () => {
    const renderer = require('../../src/services/mapRenderer');
    const kit = renderer.drawingKit();
    const cells = biomeCells().map((c) => ({ ...c, territory_id: c.district_id }));
    const L = biomeMap.buildBiomeLayout(cells, 'ru');
    const houses = [{ id: 1, realm_name: 'Своя' }, { id: 5, realm_name: 'Чужая' }];
    const realms = biomeMap.buildRealms(L, { territories: [{ id: 12, owner_house_id: 1 }, { id: 22, owner_house_id: 5 }], houses }, 1, (h) => h.realm_name);
    const base = biomeMap.drawBase(L, kit);
    const cv = kit.canvasLib.createCanvas(L.width, L.height);
    const ctx = cv.getContext('2d');
    ctx.drawImage(base, 0, 0);
    biomeMap.drawRealms(ctx, L, realms, kit);
    const px = (k, c) => [...k.getImageData(Math.round(c.x), Math.round(c.y + L.size * 0.5), 1, 1).data];
    const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
    const baseCtx = base.getContext('2d');
    // Клетки страны без подписи (дальняя от центра земель).
    const far = (r) => r.cells.reduce((b, c) => (Math.hypot(c.x - r.label.x, c.y - r.label.y) > Math.hypot(b.x - r.label.x, b.y - r.label.y) ? c : b));
    const own = far(realms.find((r) => r.own));
    const other = far(realms.find((r) => !r.own));
    expect(dist(px(ctx, own), px(baseCtx, own))).toBeGreaterThan(dist(px(ctx, other), px(baseCtx, other)));
    expect(dist(px(ctx, other), px(baseCtx, other))).toBeGreaterThan(10);
  });

  test('маршрут АФК: точки «Идти» и дела у них; по кругу; без «Идти» — дела на месте', () => {
    const targets = { 's:0': { q: 5, r: 1 }, 's:2': { q: -1, r: 8 } };
    const sc = { id: 's', steps: [
      { type: 'go', target: { kind: 'waypoint', id: 3 } },
      { type: 'gather', resource: 'stone', until: { kind: 'full' } },
      { type: 'go', target: { kind: 'building', id: 3 } },
      { type: 'deliver' }, { type: 'build' }, { type: 'eat' }
    ] };
    const r = biomeMap.afkRoute(sc, targets, { q: 0, r: 0 });
    expect(r.loop).toBe(true);
    // «Сдать» и «строить» — один значок стройки; «поесть» значка не даёт.
    expect(r.stops.map((st) => [st.q, st.r, st.acts.map((a) => a.asset)])).toEqual([
      [5, 1, ['resources/stone']], [-1, 8, ['buildings/_site']]
    ]);
    // Дела до первого «Идти» — на последней точке (там закончился прошлый проход).
    const pre = biomeMap.afkRoute({ id: 's', steps: [{ type: 'store', resource: 'all' }, ...sc.steps.slice(0, 2)] }, { 's:1': { q: 5, r: 1 } }, { q: 0, r: 0 });
    expect(pre.stops).toEqual([{ q: 5, r: 1, acts: [{ type: 'gather', resource: 'stone', asset: 'resources/stone' }, { type: 'store', asset: 'buildings/storage' }] }]);
    expect(pre.loop).toBe(false);
    // Без «Идти» — одна точка там, где слайм начал; цель не нашлась — шаг пропущен.
    const here = biomeMap.afkRoute({ id: 'h', steps: [{ type: 'hunt' }, { type: 'craft', recipe: 'fried_meat' }, { type: 'go', target: {} }] }, {}, { q: 2, r: 3 });
    expect(here).toEqual({ stops: [{ q: 2, r: 3, acts: [
      { type: 'hunt', asset: 'monsters/biter_hare' }, { type: 'craft', recipe: 'fried_meat', asset: 'buildings/tavern' }
    ] }], loop: false });
    // Последняя точка = первая — круг замыкается одной точкой.
    const back = biomeMap.afkRoute({ id: 'b', steps: [
      { type: 'go' }, { type: 'gather', resource: 'wood' }, { type: 'go' }, { type: 'sell' }, { type: 'go' }
    ] }, { 'b:0': { q: 1, r: 1 }, 'b:2': { q: 4, r: 0 }, 'b:4': { q: 1, r: 1 } }, { q: 0, r: 0 });
    expect(back.stops.map((st) => [st.q, st.r, st.acts.map((a) => a.type)])).toEqual([[1, 1, ['gather']], [4, 0, ['sell']]]);
  });

  testCanvas('маршруты АФК рисуются: линия и значки дел меняют картинку', () => {
    const renderer = require('../../src/services/mapRenderer');
    const kit = renderer.drawingKit();
    const L = biomeMap.buildBiomeLayout(biomeCells(), 'ru');
    const base = biomeMap.drawBase(L, kit);
    const [a, b] = [L.cells[0], L.cells[L.cells.length - 1]];
    const draw = (routes) => {
      const cv = kit.canvasLib.createCanvas(L.width, L.height);
      const ctx = cv.getContext('2d');
      ctx.drawImage(base, 0, 0);
      biomeMap.drawAfkRoutes(ctx, L, routes, kit);
      return cv.toBuffer('raw');
    };
    const route = { color: '#0f7f86', loop: true, cells: [a, b].map((c) => ({ q: c.q, r: c.r })),
      stops: [{ q: a.q, r: a.r, acts: [{ type: 'gather', asset: 'resources/stone' }] }, { q: b.q, r: b.r, acts: [] }] };
    expect(draw([route]).equals(draw([]))).toBe(false);
    expect(draw(null).equals(draw([]))).toBe(true);
  });

  test('маршрут «Идти к…»: оставшиеся клетки пути со следующего шага; не идёт — пусто', () => {
    const act = { type: 'move', path: [{ q: 1, r: 0 }, { q: 2, r: 0 }, { q: 3, r: 0 }], step: 1, target: { q: 3, r: 0 } };
    expect(biomeMap.remainingRoute(act)).toEqual([{ q: 2, r: 0 }, { q: 3, r: 0 }]);
    expect(biomeMap.remainingRoute({ type: 'gather' })).toEqual([]);
    expect(biomeMap.remainingRoute(null)).toEqual([]);
  });

  testCanvas('маршрут рисуется, у идущего слайма — другая картинка (кеш не путает)', async () => {
    const world = require('../../src/repositories/world');
    jest.spyOn(world, 'listBiomeCells').mockResolvedValue(biomeCells());
    jest.spyOn(world, 'listRealmOwnership').mockResolvedValue({ territories: [], houses: [] });
    jest.spyOn(require('../../src/repositories/realm'), 'titlesOf').mockResolvedValue([]);
    const { createBiomeMapService } = require('../../src/services/biomeMapService');
    const svc = createBiomeMapService();
    const still = { id: 1, q: -4, r: 0 };
    const walking = { ...still, activity: { type: 'move', path: [{ q: -3, r: 0 }, { q: -2, r: 0 }, { q: 3, r: 0 }], step: 0, target: { q: 3, r: 0 } } };
    const a = await svc.get(null, still, 'ru');
    svc.remember(a.signature, { photo: [{ file_id: 'still' }] });
    const b = await svc.get(null, walking, 'ru');
    expect(b.cached).toBe(false);
    expect(b.signature).not.toBe(a.signature);
    expect(isJpeg(b.media.fileData)).toBe(true);
    expect(b.media.fileData.equals(a.media.fileData)).toBe(false);
    jest.restoreAllMocks();
  });

  test('род на карте: другие живые слаймы рода и постройки рода (стройки отдельно), себя нет', async () => {
    const players = require('../../src/repositories/players');
    const land = require('../../src/repositories/land');
    jest.spyOn(players, 'listSlimesOfHouse').mockResolvedValue([
      { id: 1, q: 0, r: 0, state: 'idle' }, { id: 2, q: 3, r: 1, state: 'idle' }, { id: 3, q: 5, r: 0, state: 'dead' }
    ]);
    jest.spyOn(land, 'listHouseBuildings').mockResolvedValue([
      { q: 1, r: 1, kind: 'manor', status: 'active' }, { q: 2, r: 2, kind: 'tavern', status: 'site' },
      { q: 4, r: 0, kind: 'town_hall', status: 'active', state: { level: 2 } }
    ]);
    const { createBiomeMapService } = require('../../src/services/biomeMapService');
    const marks = await createBiomeMapService().houseMarks(null, { id: 1, house_id: 7 });
    expect(marks.slimes).toEqual([{ q: 3, r: 1 }]);
    expect(marks.buildings).toEqual([
      { q: 1, r: 1, asset: 'buildings/manor', site: false },
      { q: 2, r: 2, asset: 'buildings/site/tavern', fallback: 'buildings/_site', site: true },
      { q: 4, r: 0, asset: 'buildings/town_hall_town', site: false }
    ]);
    expect(marks.counts).toEqual({ slimes: 1, buildings: 2, sites: 1 });
    expect((await createBiomeMapService().houseMarks(null, { id: 1, house_id: null })).counts).toEqual({ slimes: 0, buildings: 0, sites: 0 });
    jest.restoreAllMocks();
  });

  test('карта района: слайм в середине листа, масштаб один и у края мира; названия территорий в кадре (K2)', () => {
    const cells = biomeCells().map((c) => ({ ...c, territory_id: c.district_id, territory_ru: `Т${c.district_id}`, district_ru: `Р${c.district_id}` }));
    const a = biomeMap.buildAreaLayout(cells, 'ru', { q: 0, r: 0 });
    const edge = cells[0];
    const b = biomeMap.buildAreaLayout(cells, 'ru', { q: edge.q, r: edge.r });
    for (const [L, c] of [[a, { q: 0, r: 0 }], [b, edge]]) {
      expect([L.width, L.height, L.size]).toEqual([900, 900, biomeMap.AREA_MAP.size]);
      const p = biomeMap.cellPoint(L, c.q, c.r);
      expect(p.x).toBeCloseTo(450);
      expect(p.y).toBeCloseTo(470);
    }
    expect(a.title).toMatch(/^Р/);
    expect(a.labels).toEqual([]);
    expect(a.territories.map((t) => t.text)).toEqual(expect.arrayContaining(['Т11']));
    expect(a.territoryEdges.length).toBeGreaterThan(0);
    // 6 клеток в каждую сторону помещаются по ширине.
    expect(Math.sqrt(3) * a.size * (biomeMap.AREA_MAP.radius + 0.5)).toBeLessThanOrEqual(450);
  });

  test('схема: слаймы — числом на территории, кружок не на занятой клетке (K1)', () => {
    const L = biomeMap.buildBiomeLayout(biomeCells().map((c) => ({ ...c, territory_id: c.district_id })), 'ru');
    const [a, b] = L.cells.filter((c) => c.territoryId === 11);
    const other = L.cells.find((c) => c.territoryId === 22);
    const groups = biomeMap.slimeGroups(L, [a, b, other, { q: 99, r: 99 }]);
    expect(groups.map((g) => g.n)).toEqual([2, 1]);
    const cell = L.cells.find((c) => c.x === groups[0].x && c.y === groups[0].y);
    expect(cell.territoryId).toBe(11);
    const moved = biomeMap.slimeGroups(L, [a], null, new Set([`${cell.q},${cell.r}`]))[0];
    expect([moved.x, moved.y]).not.toEqual([cell.x, cell.y]);
  });

  test('земли титула: граница района, своё и вассалов — «держит», остальное — ещё нет; королевство без границы (K5)', () => {
    const all = biomeCells().map((c) => ({ ...c, territory_id: c.district_id * 10 + (c.q % 2 ? 1 : 0) }));
    const L = biomeMap.buildBiomeLayout(all, 'ru');
    const houses = [{ id: 1, liege_house_id: null }, { id: 2, liege_house_id: 1 }, { id: 3, liege_house_id: null }];
    const own = { houses, territories: [{ id: 110, owner_house_id: 2 }, { id: 111, owner_house_id: 3 }] };
    const lands = biomeMap.buildTitleLands(L, [{ kind: 'county', unit_id: 11, name: 'Г' }, { kind: 'kingdom', unit_id: 1, name: 'К' }], own, 1);
    expect(lands[0]).toMatchObject({ name: 'Г', held: 1, total: 2, label: { x: expect.any(Number) } });
    expect(lands[0].free).toHaveLength(all.filter((c) => c.territory_id === 111).length);
    expect(lands[0].edges.length).toBeGreaterThan(5);
    expect(lands[1]).toMatchObject({ held: 1, edges: [], free: [], label: null });
    expect(biomeMap.buildTitleLands(L, [{ kind: 'county', unit_id: 11, name: 'Г' }], own, 2)[0].held).toBe(1);
    expect(biomeMap.buildTitleLands(L, [], own, 1)).toEqual([]);
  });

  testCanvas('значки рода рисуются; появилась стройка — другая картинка', async () => {
    const world = require('../../src/repositories/world');
    const players = require('../../src/repositories/players');
    const land = require('../../src/repositories/land');
    jest.spyOn(world, 'listBiomeCells').mockResolvedValue(biomeCells());
    jest.spyOn(world, 'listRealmOwnership').mockResolvedValue({ territories: [], houses: [] });
    jest.spyOn(players, 'listSlimesOfHouse').mockResolvedValue([{ id: 1, q: 0, r: 0 }, { id: 2, q: 3, r: 1 }]);
    jest.spyOn(require('../../src/repositories/realm'), 'titlesOf').mockResolvedValue([]);
    const sites = jest.spyOn(land, 'listHouseBuildings').mockResolvedValue([]);
    const { createBiomeMapService } = require('../../src/services/biomeMapService');
    const svc = createBiomeMapService();
    const me = { id: 1, house_id: 7, q: 0, r: 0 };
    const a = await svc.get(null, me, 'ru');
    sites.mockResolvedValue([{ q: -3, r: 2, kind: 'farm', status: 'site' }]);
    const b = await svc.get(null, me, 'ru');
    expect(b.signature).not.toBe(a.signature);
    expect(b.media.fileData.equals(a.media.fileData)).toBe(false);
    jest.restoreAllMocks();
  });

  test('canvas нет — сервис отдаёт null (экран текстом)', async () => {
    const { createBiomeMapService } = require('../../src/services/biomeMapService');
    const svc = createBiomeMapService({ renderer: { isAvailable: () => false, drawingKit: () => null } });
    expect(await svc.get(null, { q: 0, r: 0 }, 'ru')).toBeNull();
  });
});
