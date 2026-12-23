import { act, render, waitFor } from '@testing-library/react';
import { MapStage } from './MapStage';
import { newRig, type Size } from '../lib/camera';
import type { MapScene } from '../lib/api';

// Pixi подменён: проверяется только размер холста, а не картинка (в jsdom нет WebGL).
const pixi = vi.hoisted(() => ({ finishInit: () => {}, resize: vi.fn(), init: vi.fn() }));
vi.mock('pixi.js', () => {
  class Node { addChild() {} }
  class Application {
    canvas = document.createElement('canvas');
    stage = new Node();
    renderer = { resize: pixi.resize };
    ticker = { add() {} };
    init(o: unknown) { pixi.init(o); return new Promise<void>((r) => { pixi.finishInit = r; }); }
    destroy() {}
  }
  return { Application, Container: Node, Sprite: Node, Graphics: Node, Texture: { EMPTY: {} } };
});
vi.mock('./mapWeather', () => ({ createWeather: () => new Promise(() => {}), preloadWeather: () => Promise.resolve() }));

const scene = { signature: 's', width: 900, height: 860, hex: { size: 60, squash: 0.62 }, tiles: [], context: [], labels: [], realmLabels: [], objects: [], tint: '#ffffff' } as unknown as MapScene;

test('окно сменило размер, пока Pixi поднимался, — холст получает настоящий (баг: карта растягивалась после «Обзора мира»)', async () => {
  const at = (view: Size) => (
    <MapStage scene={scene} imageBase="/i?x" step={null} offsetMs={0} route={[]} reduced rig={newRig(null, { w: 900, h: 860 })}
      view={view} onCamera={() => {}} onReady={() => {}} onFail={() => {}} />
  );
  const { rerender } = render(at({ w: 1200, h: 800 }));
  await waitFor(() => expect(pixi.init).toHaveBeenCalledWith(expect.objectContaining({ width: 1200, height: 800 })));
  rerender(at({ w: 640, h: 900 }));
  expect(pixi.resize).not.toHaveBeenCalled();
  await act(async () => { pixi.finishInit(); });
  await waitFor(() => expect(pixi.resize).toHaveBeenLastCalledWith(640, 900));
});
