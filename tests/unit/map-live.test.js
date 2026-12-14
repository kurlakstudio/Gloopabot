// Живая карта сайта (docs/tech/web-client.md §3.5): слои картинки, спрайты объектов, тон кадра,
// объекты и шаг пути в read-модели. Полная картинка бота при этом не меняется.

const { buildMapScene, sceneSignature } = require('../../src/services/mapScene');
const { MAP_VIEWS } = require('../../src/constants/map-render');
const { spriteQuery, parseSpriteQuery } = require('../../src/services/mapSprites');
const { frameTint } = require('../../src/services/mapAtmosphere');
const { objectsOf, motionOf, geometryOf, weatherOf } = require('../../src/views/mapView');

let hasCanvas = true;
try { require('canvas'); } catch (err) { hasCanvas = false; }
const testCanvas = hasCanvas ? test : test.skip;

const NOW = new Date('2026-06-10T12:00:00Z');

function scene(climate, view) {
  const terrains = ['meadow', 'grove', 'hill', 'field', 'river', 'marsh', 'mountain', 'sea', 'foothill', 'coast'];
  const cells = [];
  for (let q = -10; q <= 10; q++) {
    for (let r = -10; r <= 10; r++) {
      const terrain = terrains[Math.abs(q * 7 + r * 3) % terrains.length];
      const tid = ['river', 'mountain', 'sea'].includes(terrain) ? null : (q < 0 ? 1 : 2);
      cells.push({ q, r, terrain, territory_id: tid, territory_ru: tid === 1 ? 'Ивовый лог' : 'Сырой брод', region_key: 'center' });
    }
  }
  const s = buildMapScene({
    center: { q: 0, r: 0 }, self: { id: 1, house_id: 1 }, cells, lang: 'ru', now: NOW, ...(view ? { view } : {}),
    buildings: [{ q: 1, r: 0, kind: 'town_hall', status: 'active', state: { level: 3 } }],
    slimes: [1, 2].map((i) => ({ id: 10 + i, q: 0, r: 1, house_id: i })),
    territories: {
      1: { counts: {}, reserves: [], bosses: [{ resource: 'wood', boss_key: 'old_oak_young', hp: 5, max_hp: 50 }] },
      2: { counts: {}, reserves: [], bosses: [] }
    }
  });
  if (climate) s.climate = { ...s.climate, ...climate };
  return s;
}

const isJpeg = (b) => Buffer.isBuffer(b) && b[0] === 0xff && b[1] === 0xd8;
const isPng = (b) => Buffer.isBuffer(b) && b.slice(1, 4).toString() === 'PNG';

describe('mapRenderer: слои для сайта', () => {
  testCanvas('без слоя и с layer all — одна и та же картинка (бот не задет)', () => {
    const renderer = require('../../src/services/mapRenderer');
    const s = scene({ weather: 'rain', season: 'winter' });
    const a = renderer.renderMapScene(s);
    expect(isJpeg(a)).toBe(true);
    expect(Buffer.compare(a, renderer.renderMapScene(s, { layer: 'all' }))).toBe(0);
  });

  testCanvas('ground — JPEG без объектов; top — PNG с прозрачностью; другой слой — ошибка', async () => {
    const renderer = require('../../src/services/mapRenderer');
    const { loadImage, createCanvas } = require('canvas');
    const s = scene();
    const ground = renderer.renderMapScene(s, { layer: 'ground' });
    const all = renderer.renderMapScene(s);
    expect(isJpeg(ground)).toBe(true);
    expect(Buffer.compare(ground, all)).not.toBe(0);
    const top = renderer.renderMapScene(s, { layer: 'top' });
    expect(isPng(top)).toBe(true);
    const img = await loadImage(top);
    const cv = createCanvas(img.width, img.height);
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0);
    // Середина острова прозрачна (там земля и объекты), рамка листа — нет.
    const self = s.rows.flatMap((r) => r.objects).find((o) => o.self);
    expect(ctx.getImageData(Math.round(self.x), Math.round(self.y), 1, 1).data[3]).toBe(0);
    expect(ctx.getImageData(8, 200, 1, 1).data[3]).toBeGreaterThan(0);
    expect(() => renderer.renderMapScene(s, { layer: 'sky' })).toThrow(/слой/);
  });

  testCanvas('top без погоды (её рисует сайт): дождь и ясно отличаются только плашкой сезона', async () => {
    const renderer = require('../../src/services/mapRenderer');
    const { loadImage, createCanvas } = require('canvas');
    const pixels = async (buf) => {
      const img = await loadImage(buf);
      const cv = createCanvas(img.width, img.height);
      cv.getContext('2d').drawImage(img, 0, 0);
      return cv.getContext('2d').getImageData(0, 0, img.width, img.height);
    };
    const rain = scene({ weather: 'rain', season: 'spring' });
    const clear = scene({ weather: 'clear', season: 'spring' });
    const a = await pixels(renderer.renderMapScene(rain, { layer: 'top' }));
    const b = await pixels(renderer.renderMapScene(clear, { layer: 'top' }));
    const below = (rain.climateTop + 80) * a.width * 4;   // ниже плашки сезона и погоды
    let diff = 0;
    for (let i = below; i < a.data.length; i++) if (a.data[i] !== b.data[i]) diff++;
    expect(diff).toBe(0);
    // На полной картинке бота дождь по-прежнему есть.
    expect(Buffer.compare(renderer.renderMapScene(rain), renderer.renderMapScene(clear))).not.toBe(0);
  });

  testCanvas('спрайт объекта: PNG, точка опоры в центре холста, фигура над ней; тень — отдельно', async () => {
    const renderer = require('../../src/services/mapRenderer');
    const { loadImage, createCanvas } = require('canvas');
    const read = async (buf) => {
      const img = await loadImage(buf);
      const cv = createCanvas(img.width, img.height);
      cv.getContext('2d').drawImage(img, 0, 0);
      return { w: img.width, h: img.height, alpha: (x, y) => cv.getContext('2d').getImageData(x, y, 1, 1).data[3] };
    };
    const body = await read(renderer.renderObjectSprite({ type: 'slime', asset: 'slimes/self', size: 54 }));
    expect(body.w % 2).toBe(0);
    expect(body.h % 2).toBe(0);
    expect(body.alpha(body.w / 2, body.h / 2 - 20)).toBeGreaterThan(0);   // тело слайма над ногами
    expect(body.alpha(body.w / 2, body.h - 2)).toBe(0);                   // ниже ног — пусто
    const shadow = renderer.renderObjectSprite({ type: 'slime', asset: 'slimes/self', size: 54 }, 'shadow');
    expect(isPng(shadow)).toBe(true);
    // Нет картинки — запасная фигура, не пустота.
    const fallback = await read(renderer.renderObjectSprite({ type: 'monster', asset: 'monsters/nobody_here', size: 60 }));
    expect(fallback.alpha(fallback.w / 2, fallback.h / 2 - 20)).toBeGreaterThan(0);
  });
});

describe('широкий вид сцены (камера сайта)', () => {
  test('радиус 4 — 61 клетка, лист шире, без плашки и рамки; бот — 19 клеток, как был; подписи сцен разные', () => {
    const wide = scene(null, MAP_VIEWS.wide);
    const bot = scene();
    expect(wide.tiles).toHaveLength(61);
    expect(bot.tiles).toHaveLength(19);
    expect(wide).toMatchObject({ width: 1760, height: 1300, view: 'wide', chrome: false, climateCenterY: 660 });
    expect(bot).toMatchObject({ width: 900, height: 860, view: 'bot', chrome: true });
    const self = wide.rows.flatMap((r) => r.objects).find((o) => o.self);
    expect(Math.round(self.x)).toBe(880);
    expect(sceneSignature(wide)).not.toBe(sceneSignature(bot));
    // Фон закрывает лист: клетки фона есть и у левого, и у правого края.
    expect(Math.min(...wide.context.map((c) => c.x))).toBeLessThan(100);
    expect(Math.max(...wide.context.map((c) => c.x))).toBeGreaterThan(1660);
    const g = geometryOf(wide, 'ru');
    expect(g).toMatchObject({ view: 'wide', chrome: false, width: 1760 });
    expect(g.weather.lines).toEqual(wide.climate.lines);
    expect(geometryOf(bot, 'ru')).toMatchObject({ view: 'bot', chrome: true });
  });

  testCanvas('слой top широкого вида — без плашки и рамки (их рисует сайт); у бота — с ними', async () => {
    const renderer = require('../../src/services/mapRenderer');
    const { loadImage, createCanvas } = require('canvas');
    const alphaAt = async (buf, x, y) => {
      const img = await loadImage(buf);
      const cv = createCanvas(img.width, img.height);
      cv.getContext('2d').drawImage(img, 0, 0);
      return cv.getContext('2d').getImageData(x, y, 1, 1).data[3];
    };
    const wide = scene(null, MAP_VIEWS.wide);
    expect(await alphaAt(renderer.renderMapScene(wide, { layer: 'top' }), 8, 400)).toBe(0);           // рамки нет
    expect(await alphaAt(renderer.renderMapScene(wide, { layer: 'top' }), 880, wide.climateTop)).toBe(0);   // плашки нет
    expect(await alphaAt(renderer.renderMapScene(scene(), { layer: 'top' }), 8, 400)).toBeGreaterThan(0);
  });
});

describe('frameTint: тон объектов по сезону и погоде', () => {
  test('ясное лето — белый; зимний дождь темнее и холоднее простого дождя', () => {
    expect(frameTint({ season: 'summer', weather: 'clear' })).toBe('#ffffff');
    expect(frameTint(null)).toBe('#ffffff');
    const rain = frameTint({ season: 'summer', weather: 'rain' });
    const winterRain = frameTint({ season: 'winter', weather: 'rain' });
    const ch = (hex, i) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
    expect(ch(rain, 0)).toBe(Math.round((1 - 0.35 + (0.35 * 150) / 255) * 255));
    for (let i = 0; i < 3; i++) expect(ch(winterRain, i)).toBeLessThan(ch(rain, i));
    expect(ch(winterRain, 2)).toBeGreaterThan(ch(winterRain, 0));   // синий гуще красного
  });
});

describe('mapSprites: адрес спрайта', () => {
  test('собирает и разбирает туда-обратно; сезон — только у декора', () => {
    const boss = { type: 'boss', asset: 'monsters/old_oak_young', fallbackAsset: 'monsters/old_oak', young: true, size: 120 };
    const q = spriteQuery(boss, 'winter');
    expect(q).not.toContain('s=');
    const parsed = parseSpriteQuery(Object.fromEntries(new URLSearchParams(q)));
    expect(parsed.spec).toEqual({ type: 'boss', asset: 'monsters/old_oak_young', size: 120, fallbackAsset: 'monsters/old_oak', young: true, rare: false, overlay: null, season: null });
    expect(parsed.part).toBe('body');
    expect(parsed.key).toBe(q);
    const decor = spriteQuery({ type: 'decor', asset: 'decor/grove_2', size: 70 }, 'autumn', 'shadow');
    expect(parseSpriteQuery(Object.fromEntries(new URLSearchParams(decor)))).toMatchObject({ part: 'shadow', spec: { season: 'autumn' } });
  });

  test('отказывает неверному: тип, путь с «..», размер, сезон, часть', () => {
    const ok = { t: 'slime', a: 'slimes/self', h: '54' };
    expect(parseSpriteQuery(ok)).not.toBeNull();
    for (const bad of [
      { ...ok, t: 'dragon' }, { ...ok, a: '../secret' }, { ...ok, a: 'slimes/../../x' }, { ...ok, a: 'Slimes/Self' },
      { ...ok, h: '0' }, { ...ok, h: '5000' }, { ...ok, h: '12.5' }, { ...ok, f: '/etc/passwd' }, { ...ok, o: 'a b' },
      { ...ok, s: 'monsoon' }, { ...ok, p: 'glow' }, { ...ok, a: ['slimes/self'] }
    ]) expect(parseSpriteQuery(bad)).toBeNull();
  });
});

describe('mapView: объекты и шаг для живой карты', () => {
  test('objectsOf: все объекты в порядке рисования, один свой, адреса со версией ассетов', () => {
    const s = scene();
    const objs = objectsOf(s, '12:345');
    expect(objs).toHaveLength(s.rows.reduce((n, r) => n + r.objects.length, 0));
    expect(objs.filter((o) => o.self)).toHaveLength(1);
    expect(objs.map((o) => o.type)).toEqual(expect.arrayContaining(['slime', 'building', 'boss']));
    for (const o of objs) {
      expect(o.sprite).toMatch(/^\/api\/map\/sprite\?t=/);
      expect(o.sprite).toMatch(/&v=12%3A345$/);
      expect(o.shadow).toContain('p=shadow');
    }
    const g = geometryOf(s, 'ru', { assets: '1:2' });
    expect(g.objects).toHaveLength(objs.length);
    expect(g.tint).toBe(frameTint(s.climate));
  });

  test('weatherOf: вид и сезон, seed от начала погоды и клетки, картинки туч и тумана с версией', () => {
    const s = scene({ weather: 'storm', season: 'summer', weatherFrom: 1765000000000 });
    const w = weatherOf(s, '3:9');
    expect(w).toMatchObject({ season: 'summer', kind: 'storm', centerY: expect.any(Number), top: expect.any(Number) });
    expect(w.seed).toBe(weatherOf(s, null).seed);
    expect(weatherOf(scene({ weather: 'storm', season: 'summer', weatherFrom: 1765000999000 }), null).seed).not.toBe(w.seed);
    expect(w.images).toEqual({ cloud: '/api/map/assets/weather/cloud.png?v=3%3A9', fog: '/api/map/assets/weather/fog.png?v=3%3A9' });
    expect(geometryOf(s, 'ru').weather).toMatchObject({ kind: 'storm' });
    expect(geometryOf(s, 'ru').context.every((c) => typeof c.flooded === 'boolean')).toBe(true);
    expect(weatherOf({ ...s, climate: null }, null)).toBeNull();
  });

  const slime = (activity) => ({ q: 3, r: 4, activity });
  const arrows = [{ q: 4, r: 4, stepMs: 60000 }];

  test('motionOf: шаг по step_at и next_at; без step_at — next_at минус время шага стрелки', () => {
    const path = [{ q: 4, r: 4 }, { q: 5, r: 4 }];
    expect(motionOf(slime({ type: 'move', path, step: 0, step_at: '2026-12-13T10:00:00.000Z', next_at: '2026-12-13T10:02:00.000Z' }), arrows))
      .toEqual({ from: { q: 3, r: 4 }, to: { q: 4, r: 4 }, startsAt: '2026-12-13T10:00:00.000Z', arrivesAt: '2026-12-13T10:02:00.000Z' });
    expect(motionOf(slime({ type: 'move', path, step: 0, next_at: '2026-12-13T10:02:00.000Z' }), arrows))
      .toMatchObject({ startsAt: '2026-12-13T10:01:00.000Z' });
  });

  test('motionOf: не идёт, другое занятие, нет next_at, конец пути, битое время — null', () => {
    const path = [{ q: 4, r: 4 }];
    expect(motionOf(slime(null), arrows)).toBeNull();
    expect(motionOf(slime({ type: 'gather', minutes: 5 }), arrows)).toBeNull();
    expect(motionOf(slime({ type: 'move', path, step: 0 }), arrows)).toBeNull();
    expect(motionOf(slime({ type: 'move', path, step: 1, next_at: '2026-12-13T10:02:00Z' }), arrows)).toBeNull();
    expect(motionOf(slime({ type: 'move', path: [{ q: 9, r: 9 }], step: 0, next_at: '2026-12-13T10:02:00Z' }), arrows)).toBeNull();
    expect(motionOf(slime({ type: 'move', path, step: 0, step_at: '2026-12-13T10:05:00Z', next_at: '2026-12-13T10:02:00Z' }), arrows)).toBeNull();
  });
});
