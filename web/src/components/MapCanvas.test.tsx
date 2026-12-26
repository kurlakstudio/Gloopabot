import { fireEvent, render } from '@testing-library/react';
import { MapCanvas } from './MapCanvas';
import type { MapScene } from '../lib/api';

// Живой слой подменён заглушкой: в jsdom нет WebGL, проверяется только разметка MapCanvas.
vi.mock('./MapStage', () => ({
  MapStage: () => <div data-testid="stage" />,
  preloadScene: () => Promise.resolve(),
  layerUrl: (base: string, sc: { signature: string }, layer: string | null) => `${base}${layer ? `&layer=${layer}` : ''}&v=${sc.signature}`
}));
vi.mock('../lib/locale', () => ({ useLocale: () => ({ t: (k: string) => k, lang: 'ru', setLang: () => {}, ready: true }) }));

const tile = (q: number, r: number, x: number, y: number, extra = {}) => ({
  q, r, xy: { x: q, y: r }, x, y, terrain: 'meadow', territoryId: 1, distance: Math.max(Math.abs(q), Math.abs(r)),
  flooded: false, passable: true, slimes: 0, buildings: [], monsters: [], boss: null, icons: [], realm: null, ...extra
});

const scene: MapScene = {
  signature: 'sig1', width: 900, height: 860, hex: { size: 60, squash: 0.62 },
  tiles: [tile(0, 0, 450, 400), tile(1, 0, 550, 400), tile(0, 1, 500, 470)],
  context: [], labels: [{ territoryId: 1, text: 'Луг', x: 450, y: 500 }], realmLabels: [],
  objects: [{ type: 'slime', x: 450, y: 400, h: 54, self: true, sprite: '/api/map/sprite?t=slime&a=slimes/self&h=54', shadow: '/api/map/sprite?t=slime&a=slimes/self&h=54&p=shadow' }],
  tint: '#ffffff'
};

describe('MapCanvas (без WebGL — картинка целиком, как до живой карты)', () => {
  test('jsdom: одна картинка сцены без слоя, гексы, пунктир пути и клик «идти»', () => {
    const onPick = vi.fn();
    const { container } = render(
      <MapCanvas scene={scene} imageBase="/api/map/image/7?lang=ru" center={{ q: 0, r: 0 }} route={[{ q: 1, r: 0 }]} onPick={onPick} lang="ru" />
    );
    const imgs = container.querySelectorAll('img');
    expect(imgs).toHaveLength(1);
    expect(imgs[0].getAttribute('src')).toBe('/api/map/image/7?lang=ru&v=sig1');
    expect(container.querySelector('.map-wrap')).not.toHaveClass('map-animated');
    expect(container.querySelectorAll('polygon.hex[data-cell]')).toHaveLength(3);
    expect(container.querySelector('polyline.route')?.getAttribute('points')).toBe('450,400 550,400');
    fireEvent.click(container.querySelector('polygon[data-cell="1,0"]')!);
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ q: 1, r: 0 }));
    fireEvent.click(container.querySelector('polygon[data-cell="0,0"]')!);   // своя клетка — не ходить
    expect(onPick).toHaveBeenCalledTimes(1);
  });
});

describe('MapCanvas (живой режим)', () => {
  test('обёртка — map-animated, а не live: класс .live — пульсирующий индикатор в шапке (карта мигала, 2026-12-13)', () => {
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Chrome');
    const ctx = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as never);
    const { container, getByTestId } = render(
      <MapCanvas scene={scene} imageBase="/api/map/image/7?lang=ru" center={{ q: 0, r: 0 }} route={[]} onPick={null} lang="ru" />
    );
    const wrap = container.querySelector('.map-wrap')!;
    expect(wrap).toHaveClass('map-animated');
    expect(wrap).not.toHaveClass('live');
    expect(getByTestId('stage')).toBeInTheDocument();
    // До первой сцены Pixi — заставка: картинка целиком; слоёв земли и верха в DOM нет (они в Pixi).
    const srcs = [...container.querySelectorAll('img')].map((i) => i.getAttribute('src'));
    expect(srcs).toEqual(['/api/map/image/7?lang=ru&v=sig1']);
    ua.mockRestore();
    ctx.mockRestore();
  });
});

describe('MapCanvas (камера, широкая сцена)', () => {
  test('гексы смотрят окном камеры вокруг своего слайма; плашка сезона, рамка и кнопки — поверх', () => {
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Chrome');
    const ctx = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as never);
    const wide: MapScene = {
      ...scene, width: 1760, height: 1300, view: 'wide', chrome: false,
      tiles: [tile(0, 0, 880, 660), tile(1, 0, 1053, 660)],
      objects: [{ ...scene.objects[0], x: 880, y: 660 }],
      weather: { season: 'spring', kind: 'rain', seed: 1, centerY: 660, top: 60, lines: ['Весна, день 7', 'Дождь до 14:24'], images: { cloud: '/c.png', fog: '/f.png' } }
    };
    const { container, getByText, getByLabelText } = render(
      <MapCanvas scene={wide} imageBase="/api/map/image/7?lang=ru&view=wide" center={{ q: 0, r: 0 }} route={[]} onPick={null} lang="ru" />
    );
    // Окно 900×860 при масштабе 1, слайм — в 450, 500 окна (ниже середины, как у бота).
    expect(container.querySelector('svg.map-overlay')?.getAttribute('viewBox')).toBe('430.00 160.00 900.00 860.00');
    expect(container.querySelector('.map-stack')).toHaveClass('map-camera');
    expect(container.querySelector('.map-frame')).toBeInTheDocument();
    expect(getByText('Весна, день 7')).toBeInTheDocument();
    expect(getByText('Дождь до 14:24')).toBeInTheDocument();
    for (const key of ['web.map_zoom_in', 'web.map_zoom_out', 'web.map_follow']) expect(getByLabelText(key)).toBeInTheDocument();
    expect(getByLabelText('web.map_follow')).toHaveAttribute('aria-pressed', 'true');
    // Заставка — картинка целиком, кадрированная окном: ширина сцены / ширина окна.
    const ph = container.querySelector('img.map-placeholder') as HTMLImageElement;
    expect(ph.getAttribute('src')).toBe('/api/map/image/7?lang=ru&view=wide&v=sig1');
    expect(ph.style.width).toBe(`${(1760 / 900) * 100}%`);
    ua.mockRestore();
    ctx.mockRestore();
  });

  test('сцена бота (chrome) — без своей плашки и рамки: они на картинке', () => {
    const { container } = render(
      <MapCanvas scene={{ ...scene, chrome: true, view: 'bot' }} imageBase="/api/map/image/7?lang=ru" center={{ q: 0, r: 0 }} route={[]} onPick={null} lang="ru" />
    );
    expect(container.querySelector('.map-frame')).toBeNull();
    expect(container.querySelector('.map-badge')).toBeNull();
    expect(container.querySelector('.map-controls')).toBeNull();   // jsdom — без живого слоя, без камеры
  });
});

describe('MapCanvas: значки внимания', () => {
  test('картинка не загрузилась — кружок с эмодзи, а не битая картинка', () => {
    const { container } = render(
      <MapCanvas scene={scene} imageBase="/api/map/image/7?lang=ru" center={{ q: 0, r: 0 }} route={[]} onPick={null} lang="ru" marks={{ '1,0': ['exhausted'] }} />
    );
    fireEvent.error(container.querySelector('image.att-mark')!);
    expect(container.querySelector('image.att-mark')).toBeNull();
    expect(container.querySelector('g.att-mark')?.textContent).toBe('😵');
  });
});

describe('MapCanvas: слои главного экрана (docs/tech/web-client-v2.md)', () => {
  test('туман, подсветка стройки, путь до клика, выбранная клетка, значки внимания; клик — окно клетки, бросок карточки', () => {
    const fogScene: MapScene = { ...scene, tiles: [tile(0, 0, 450, 400), tile(1, 0, 550, 400, { fog: true }), tile(0, 1, 500, 470)] };
    const onCell = vi.fn();
    const onPick = vi.fn();
    const onDrop = vi.fn();
    const onDrag = vi.fn();
    const { container } = render(
      <MapCanvas scene={fogScene} imageBase="/api/map/image/7?lang=ru" center={{ q: 0, r: 0 }} route={[]} onPick={onPick} lang="ru"
        fill view={{ w: 1200, h: 800 }} onCell={onCell} picked={{ q: 0, r: 1 }} marks={{ '1,0': ['stalled', 'idle'], '9,9': ['fight'] }}
        highlight={[{ q: 0, r: 0, here: true }, { q: 0, r: 1, here: false }]} preview={[{ q: 0, r: 1 }]}
        onDragCell={onDrag} onDropCell={onDrop} dropAt={{ q: 0, r: 1 }} />
    );
    expect(container.querySelectorAll('polygon.hex.fog')).toHaveLength(1);
    expect(container.querySelectorAll('polygon.hex.build')).toHaveLength(2);
    expect(container.querySelectorAll('polygon.hex.build.here')).toHaveLength(1);
    expect(container.querySelector('polyline.route.preview')?.getAttribute('points')).toBe('450,400 500,470');
    expect(container.querySelector('polygon.hex.picked')).not.toBeNull();
    expect(container.querySelector('polygon.hex.drop.ok')).not.toBeNull();
    const marks = [...container.querySelectorAll('image.att-mark')].map((i) => i.getAttribute('href'));
    expect(marks).toEqual(['/ui/att/stalled.png', '/ui/att/idle.png']); // клетки вне сцены — без значков
    expect(container.querySelector('.map-frame')).toBeNull(); // на весь экран — без рамки листа
    fireEvent.click(container.querySelector('polygon[data-cell="0,0"]')!);
    expect(onCell).toHaveBeenCalledWith(expect.objectContaining({ q: 0, r: 0 })); // своя клетка — тоже окно клетки
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.dragOver(container.querySelector('polygon[data-cell="0,1"]')!);
    expect(onDrag).toHaveBeenCalledWith(expect.objectContaining({ q: 0, r: 1 }));
    fireEvent.drop(container.querySelector('polygon[data-cell="0,1"]')!);
    expect(onDrop).toHaveBeenCalledWith(expect.objectContaining({ q: 0, r: 1 }));
  });
});
