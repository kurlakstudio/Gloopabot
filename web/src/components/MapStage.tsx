import { useEffect, useRef } from 'react';
import type { Application, Container, Graphics, Sprite, Texture } from 'pixi.js';
import type { MapObject, MapScene } from '../lib/api';
import {
  breath, dashSegments, depthAmong, follow, hopPose, monsterIdle, sceneShift, stepTarget,
  type Pt, type QR, type StepTiming
} from '../lib/motion';
import { createWeather, preloadWeather, type WeatherLayer } from './mapWeather';
import { clampCamera, followTarget, rectOf, stepRig, VIEW, type Camera, type CameraRig, type Size } from '../lib/camera';

// Живая карта (docs/tech/web-client.md §3.5) целиком на PixiJS (WebGL, без него — canvas): слой земли,
// тени, объекты, слой верха (серверные картинки ?layer=ground|top) и пунктир пути — в одной сцене,
// поэтому новая сцена подменяет старую за один кадр, без мигания картинок. Спрайты объектов рисует
// сервер (/api/map/sprite: тот же рендерер, что у бота); здесь слаймы дышат, звери качаются и
// вздрагивают, под боссом пульсирует свечение, свой слайм прыгает по шагу пути, при приземлении —
// пыль или брызги; погода и рябь воды — mapWeather. Pixi грузится отдельным чанком: страницы без карты его не тянут.

type Pixi = typeof import('pixi.js');
let pixiModule: Promise<Pixi> | null = null;
const loadPixi = (): Promise<Pixi> => (pixiModule ??= import('pixi.js'));

// Спрайты объектов — кеш на всё время вкладки (их немного, повторяются); слои земли и верха —
// свои на каждую сцену: старые выгружаются из видеопамяти, когда сцену сменили.
const textures = new Map<string, Promise<Texture | null>>();
const layerTextures = new Map<string, Promise<Texture | null>>();

function loadInto(cache: Map<string, Promise<Texture | null>>, url: string): Promise<Texture | null> {
  let p = cache.get(url);
  if (!p) {
    p = loadPixi().then(async ({ Texture: T }) => {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      try {
        await img.decode();
        return T.from(img);
      } catch {
        cache.delete(url);   // попробовать снова со следующей сценой
        return null;
      }
    });
    cache.set(url, p);
  }
  return p;
}

const loadTexture = (url: string) => loadInto(textures, url);

function dropLayer(url: string) {
  const p = layerTextures.get(url);
  layerTextures.delete(url);
  p?.then((t) => t?.destroy(true));
}

/** Адрес слоя картинки сцены: земля, верх или целиком (null — для запасного режима и заставки). */
export function layerUrl(imageBase: string, sc: MapScene, layer: 'ground' | 'top' | null): string {
  return `${imageBase}${layer ? `&layer=${layer}` : ''}&v=${sc.signature}`;
}

/** Загрузить сцену заранее — слои и спрайты: её показывают, когда всё готово. */
export async function preloadScene(scene: MapScene, imageBase: string): Promise<void> {
  const urls = new Set(scene.objects.flatMap((o) => [o.sprite, o.shadow]));
  await Promise.all([
    ...[...urls].map(loadTexture),
    loadInto(layerTextures, layerUrl(imageBase, scene, 'ground')),
    loadInto(layerTextures, layerUrl(imageBase, scene, 'top')),
    loadPixi().then((PIXI) => preloadWeather(PIXI, scene.weather))
  ]);
}

const WATER = new Set(['river', 'sea', 'marsh', 'floodplain', 'coast']);
const ROUTE = { color: 0xb8432f, width: 5, dash: 12, gap: 9, speed: 0.03 };
const RING = { color: 0xffd166, width: 3 };
const AURA = { color: 0xff4a2e, min: 0.12, max: 0.42 };

interface Props {
  scene: MapScene;
  /** Адрес картинки сцены без слоя: /api/map/image/<id>?lang=… */
  imageBase: string;
  /** Шаг своего слайма во времени сервера; null — стоит. */
  step: (StepTiming & { from: QR; to: QR }) | null;
  /** Поправка к Date.now() до часов сервера. */
  offsetMs: number;
  /** Остаток пути после текущего шага — центры клеток сцены. */
  route: Pt[];
  reduced: boolean;
  /** Камера (общая с MapCanvas): окно view на сцену. */
  rig: CameraRig;
  /** Окно камеры в логических px: по умолчанию лист бота (VIEW); на главном экране сайта — размер экрана. */
  view?: Size;
  /** Камера сдвинулась — подогнать SVG-гексы и подсказку (без перерисовки React). */
  onCamera: (cam: Camera) => void;
  /** Первая сцена нарисована — можно убрать заставку. */
  onReady: () => void;
  /** Pixi не поднялся (нет WebGL и canvas, ошибка) — показать картинку целиком. */
  onFail: () => void;
}

interface Dust { g: Graphics; vx: number; vy: number; age: number }
interface Idle {
  sprite: Sprite; shadow: Sprite; obj: MapObject; kind: 'slime' | 'monster' | 'boss'; seed: number; aura: Graphics | null;
}
interface Live {
  app: Application;
  world: Container;
  ground: Sprite; water: Container; shadows: Container; objects: Container; overlay: Container; sky: Container; top: Sprite;
  weather: WeatherLayer | null;
  route: Graphics;
  layers: string[];
  self: { sprite: Sprite; shadow: Sprite; ring: Graphics; obj: MapObject } | null;
  idle: Idle[];
  ys: number[];
  cur: Pt | null;
  lastHop: number;
  dust: Dust[];
}

export function MapStage({ scene, imageBase, step, offsetMs, route, reduced, rig, view = VIEW, onCamera, onReady, onFail }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const live = useRef<Live | null>(null);
  const props = useRef({ scene, imageBase, step, offsetMs, route, reduced, rig, onCamera, view });
  props.current = { scene, imageBase, step, offsetMs, route, reduced, rig, onCamera, view };
  const built = useRef<MapScene | null>(null);
  const failRef = useRef(onFail);
  failRef.current = onFail;
  const readyRef = useRef(onReady);
  readyRef.current = onReady;

  // Поднять Pixi один раз на компонент.
  useEffect(() => {
    let cancelled = false;
    let app: Application | null = null;
    (async () => {
      try {
        const PIXI = await loadPixi();
        app = new PIXI.Application();
        // Холст — окно камеры (view), сцена внутри world двигается и масштабируется камерой.
        await app.init({
          width: props.current.view.w, height: props.current.view.h, backgroundAlpha: 0, antialias: true,
          resolution: Math.min(window.devicePixelRatio || 1, 2), autoDensity: false, preference: ['webgl', 'canvas']
        });
        if (cancelled) { app.destroy(true, { children: true }); return; }
        const canvas = app.canvas;
        canvas.className = 'map-layer map-live';
        host.current?.appendChild(canvas);
        // Мир (камера): земля → вода (рябь) → тени → объекты → пыль → верх (полоски, подписи) → путь;
        // поверх мира, в координатах окна, — небо (погода).
        const world = new PIXI.Container();
        const ground = new PIXI.Sprite(PIXI.Texture.EMPTY);
        const water = new PIXI.Container();
        const shadows = new PIXI.Container();
        const objects = new PIXI.Container();
        objects.sortableChildren = true;
        const overlay = new PIXI.Container();
        const sky = new PIXI.Container();
        const top = new PIXI.Sprite(PIXI.Texture.EMPTY);
        const routeG = new PIXI.Graphics();
        world.addChild(ground, water, shadows, objects, overlay, top, routeG);
        app.stage.addChild(world, sky);
        const l: Live = {
          app, world, ground, water, shadows, objects, overlay, sky, top, weather: null, route: routeG, layers: [],
          self: null, idle: [], ys: [], cur: null, lastHop: -1, dust: []
        };
        live.current = l;
        // Пока Pixi поднимался, окно могло получить настоящий размер: эффект ниже его пропустил
        // (холста ещё не было), и картинка растягивалась (баг 2026-12-15: после «Обзора мира»).
        const size = props.current.view;
        app.renderer.resize(size.w, size.h);
        lastView.current = `${Math.round(size.w)}x${Math.round(size.h)}`;
        const first = props.current.scene;
        built.current = first;
        await build(PIXI, l, first, props.current.imageBase, null);
        if (live.current !== l) return;
        app.ticker.add((ticker) => frame(PIXI, l, ticker.deltaMS));
        readyRef.current();
      } catch (err) {
        console.warn('[map] живой слой не поднялся:', err);
        if (!cancelled) failRef.current();
      }
    })();
    return () => {
      cancelled = true;
      live.current?.layers.forEach(dropLayer);
      live.current = null;
      built.current = null;
      if (app?.renderer) app.destroy(true, { children: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Новая сцена — пересобрать (MapCanvas меняет сцену, когда preloadScene всё загрузил).
  useEffect(() => {
    const l = live.current;
    if (!l || built.current === scene) return;
    const prev = built.current;
    built.current = scene;
    const base = imageBase;
    loadPixi().then((PIXI) => { if (live.current === l && built.current === scene) build(PIXI, l, scene, base, prev); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene]);

  // Окно камеры поменяло размер (главный экран: окно браузера) — холст и погода под новый размер.
  const viewKey = `${Math.round(view.w)}x${Math.round(view.h)}`;
  const lastView = useRef(viewKey);
  useEffect(() => {
    const l = live.current;
    if (!l || lastView.current === viewKey) return;
    lastView.current = viewKey;
    l.app.renderer.resize(view.w, view.h);
    const sc = built.current;
    if (sc) loadPixi().then((PIXI) => { if (live.current === l && built.current === sc) build(PIXI, l, sc, props.current.imageBase, sc); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewKey]);

  /**
   * Пересобрать сцену за один кадр: всё грузится до первой правки, сама подмена — синхронно.
   * Свой слайм сохраняет место на экране (с поправкой на сдвиг сцен).
   */
  async function build(PIXI: Pixi, l: Live, sc: MapScene, base: string, prev: MapScene | null) {
    const tex = new Map<string, Texture | null>();
    const groundUrl = layerUrl(base, sc, 'ground');
    const topUrl = layerUrl(base, sc, 'top');
    const [groundTex, topTex, weather] = await Promise.all([
      loadInto(layerTextures, groundUrl), loadInto(layerTextures, topUrl), createWeather(PIXI, sc, props.current.view, props.current.reduced),
      ...sc.objects.flatMap((o) => [o.sprite, o.shadow]).map(async (u) => { tex.set(u, await loadTexture(u)); })
    ]);
    if (live.current !== l || built.current !== sc) { weather.destroy(); return; }
    l.ground.texture = groundTex ?? PIXI.Texture.EMPTY;
    l.top.texture = topTex ?? PIXI.Texture.EMPTY;
    l.weather?.destroy();
    l.weather = weather;
    l.water.addChild(weather.water);
    l.sky.addChild(weather.sky);
    weather.update(0, Date.now() + props.current.offsetMs);
    for (const old of l.layers) if (old !== groundUrl && old !== topUrl) dropLayer(old);
    l.layers = [groundUrl, topUrl];
    for (const c of [l.shadows, l.objects, l.overlay]) c.removeChildren().forEach((ch) => ch.destroy());
    l.dust = [];
    l.idle = [];
    const keepCur = l.cur;
    l.self = null;
    l.ys = [];
    const selfCenter = sc.objects.find((o) => o.self);
    sc.objects.forEach((o, i) => {
      const shTex = tex.get(o.shadow);
      const bodyTex = tex.get(o.sprite);
      const shadow = new PIXI.Sprite(shTex ?? PIXI.Texture.EMPTY);
      shadow.anchor.set(0.5);
      shadow.position.set(o.x, o.y);
      shadow.tint = sc.tint;
      l.shadows.addChild(shadow);
      const sprite = new PIXI.Sprite(bodyTex ?? PIXI.Texture.EMPTY);
      sprite.anchor.set(0.5);
      sprite.position.set(o.x, o.y);
      sprite.tint = sc.tint;
      sprite.zIndex = i;
      l.objects.addChild(sprite);
      if (o.self) {
        const ring = new PIXI.Graphics().ellipse(0, 0, o.h * 0.55, o.h * 0.18).stroke({ color: RING.color, width: RING.width });
        ring.tint = sc.tint;
        ring.position.set(o.x, o.y);
        l.objects.addChild(ring);
        l.self = { sprite, shadow, ring, obj: o };
      } else {
        l.ys.push(o.y);
        // seed от места на карте: тот же зверь после перечитывания сцены не сбивается с ритма.
        const seed = Math.round(o.x * 7 + o.y * 13);
        if (o.type === 'slime') l.idle.push({ sprite, shadow, obj: o, kind: 'slime', seed, aura: null });
        else if (o.type === 'monster' || o.type === 'boss') {
          let aura: Graphics | null = null;
          if (o.type === 'boss') {
            aura = new PIXI.Graphics().ellipse(0, 0, o.h * 0.55, o.h * 0.18).fill({ color: AURA.color });
            aura.blendMode = 'add';
            aura.position.set(o.x, o.y);
            aura.zIndex = i - 0.5;
            l.objects.addChild(aura);
          }
          l.idle.push({ sprite, shadow, obj: o, kind: o.type, seed, aura });
        }
      }
    });
    // Свой слайм был на старой сцене в keepCur: в координатах новой — минус сдвиг между сценами.
    // Далеко от своего места (другой слайм, телепорт) — сразу на место, без перелёта через карту.
    let cur: Pt | null = null;
    if (prev && keepCur && selfCenter) {
      const shift = sceneShift(prev.tiles, sc.tiles, centerOf(sc));
      const moved = shift ? { x: keepCur.x - shift.x, y: keepCur.y - shift.y } : keepCur;
      if (Math.hypot(moved.x - selfCenter.x, moved.y - selfCenter.y) < 250) cur = moved;
      // Камера — туда же: та же точка мира остаётся в том же месте окна, карта не прыгает.
      if (shift && cur) {
        const r = props.current.rig;
        r.cam = { ...r.cam, x: r.cam.x - shift.x, y: r.cam.y - shift.y };
        if (r.target) r.target = { ...r.target, x: r.target.x - shift.x, y: r.target.y - shift.y };
      }
    }
    l.cur = cur;
    // Другой слайм или прыжок через карту: камера сразу к своему слайму, без проезда через лист.
    const r = props.current.rig;
    if (!cur && selfCenter && r.follow) r.cam = clampCamera(followTarget({ x: selfCenter.x, y: selfCenter.y }, r.zoom), { w: sc.width, h: sc.height }, props.current.view);
  }

  /** Кадр: дыхание, шаг своего слайма, пунктир пути, пыль. */
  function frame(PIXI: Pixi, l: Live, dt: number) {
    const { scene: sc, step: st, offsetMs: off, route: rt, reduced: rd } = props.current;
    const now = Date.now() + off;
    l.weather?.update(dt, now);
    if (!rd) for (const it of l.idle) {
      if (it.kind === 'slime') {
        const b = breath('slime', now, it.seed);
        it.sprite.scale.set(b.sx, b.sy);
        continue;
      }
      const p = monsterIdle(it.kind, now, it.seed);
      it.sprite.position.set(it.obj.x, it.obj.y - p.lift);
      it.sprite.scale.set(p.sx, p.sy);
      it.sprite.rotation = p.rot;
      const k = 1 - p.lift / 30;
      it.shadow.scale.set(k);
      it.shadow.alpha = k;
      if (it.aura) it.aura.alpha = AURA.min + (AURA.max - AURA.min) * p.aura;
    } else for (const it of l.idle) if (it.aura) it.aura.alpha = AURA.min;
    const self = l.self;
    if (self) {
      const rest = { x: self.obj.x, y: self.obj.y };
      let target = rest;
      let lift = 0;
      let sx = 1;
      let sy = 1;
      let rate = 6;
      if (st) {
        const to = stepTarget(sc.tiles, rest, st.from, st.to) ?? rest;
        const pose = hopPose(st, now, rd);
        target = { x: rest.x + (to.x - rest.x) * pose.along, y: rest.y + (to.y - rest.y) * pose.along };
        lift = pose.lift;
        sx = pose.sx;
        sy = pose.sy;
        rate = 16;
        if (!rd && l.lastHop >= 0 && pose.hop > l.lastHop) {
          spawnDust(PIXI, l, l.cur ?? target, WATER.has(terrainAt(sc, st.to) ?? '') && pose.along > 0.5);
        }
        l.lastHop = pose.hop;
      } else {
        l.lastHop = -1;
        if (!rd) ({ sx, sy } = breath('slime', now, 0));
      }
      l.cur = l.cur ? follow(l.cur, target, dt, rd ? 30 : rate) : target;
      const c = l.cur;
      self.sprite.position.set(c.x, c.y - lift);
      self.sprite.scale.set(sx, sy);
      self.sprite.zIndex = depthAmong(l.ys, c.y);
      const k = Math.max(0.55, 1 - lift / 40);
      self.shadow.position.set(c.x, c.y);
      self.shadow.scale.set(k);
      self.shadow.alpha = k;
      self.ring.position.set(c.x, c.y);
      self.ring.zIndex = self.sprite.zIndex - 0.01;
      self.ring.alpha = rd ? 1 : 0.7 + 0.3 * Math.sin(now / 320);
    }
    // Камера: за слаймом или к цели кнопки, в пределах сцены; мир — под окно камеры.
    const cam = stepRig(props.current.rig, l.cur, { w: sc.width, h: sc.height }, dt, rd, props.current.view);
    const view = rectOf(cam, props.current.view);
    l.world.scale.set(cam.zoom);
    l.world.position.set(-view.x * cam.zoom, -view.y * cam.zoom);
    props.current.onCamera(cam);
    // Пунктир пути: от слайма через оставшиеся клетки, бежит вперёд.
    l.route.clear();
    if (rt.length && l.cur) {
      const segs = dashSegments([l.cur, ...rt], ROUTE.dash, ROUTE.gap, rd ? 0 : -now * ROUTE.speed);
      for (const [a, b] of segs) l.route.moveTo(a.x, a.y).lineTo(b.x, b.y);
      if (segs.length) l.route.stroke({ color: ROUTE.color, width: ROUTE.width, cap: 'round', alpha: 0.95 });
    }
    // Пыль.
    for (let i = l.dust.length - 1; i >= 0; i--) {
      const d = l.dust[i];
      d.age += dt;
      d.g.x += (d.vx * dt) / 1000;
      d.g.y += (d.vy * dt) / 1000;
      d.g.alpha = Math.max(0, 1 - d.age / 450);
      d.g.scale.set(1 + d.age / 400);
      if (d.age >= 450) { d.g.destroy(); l.dust.splice(i, 1); }
    }
  }

  function spawnDust(PIXI: Pixi, l: Live, at: Pt, water: boolean) {
    const color = water ? 0xcfe6ff : 0xd9c7a3;
    for (let i = 0; i < 5; i++) {
      const a = Math.PI * (0.1 + 0.8 * Math.random()) * (i % 2 ? 1 : -1) + (i % 2 ? 0 : Math.PI);
      const g = new PIXI.Graphics().circle(0, 0, 2 + Math.random() * 2).fill({ color, alpha: water ? 0.85 : 0.7 });
      g.position.set(at.x + Math.cos(a) * 6, at.y + Math.sin(a) * 2);
      l.overlay.addChild(g);
      l.dust.push({ g, vx: Math.cos(a) * (20 + Math.random() * 20), vy: -6 - Math.random() * (water ? 18 : 8), age: 0 });
    }
  }

  return <div ref={host} className="map-layer map-live-host" aria-hidden="true" />;
}

/** Клетка своего слайма на сцене — центр (distance 0). */
function centerOf(sc: MapScene): QR {
  const t = sc.tiles.find((x) => x.distance === 0);
  return t ? { q: t.q, r: t.r } : { q: 0, r: 0 };
}

function terrainAt(sc: MapScene, c: QR): string | null {
  return sc.tiles.find((t) => t.q === c.q && t.r === c.r)?.terrain ?? null;
}
