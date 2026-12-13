import { fireEvent, render } from '@testing-library/react';
import { MapCanvas } from './MapCanvas';
import type { MapScene } from '../lib/api';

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
    expect(container.querySelector('.map-wrap')).not.toHaveClass('live');
    expect(container.querySelectorAll('polygon.hex[data-cell]')).toHaveLength(3);
    expect(container.querySelector('polyline.route')?.getAttribute('points')).toBe('450,400 550,400');
    fireEvent.click(container.querySelector('polygon[data-cell="1,0"]')!);
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ q: 1, r: 0 }));
    fireEvent.click(container.querySelector('polygon[data-cell="0,0"]')!);   // своя клетка — не ходить
    expect(onPick).toHaveBeenCalledTimes(1);
  });
});
