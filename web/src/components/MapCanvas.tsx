import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MapScene, MapTile, MapContextTile, MapMotion } from '../lib/api';
import { hexPointsAttr } from '../lib/hexmap';
import { useLocale } from '../lib/locale';
import { stepTiming, type Pt } from '../lib/motion';
import {
  clampCamera, fitZoom, MAX_ZOOM, newRig, panBy, rectOf, sceneToView, VIEW, viewBoxOf, ZOOM_STEP, zoomAt,
  type Camera, type CameraRig, type Size
} from '../lib/camera';
import { ATTENTION } from '../lib/worldRender';
import { MapStage, layerUrl as buildLayerUrl, preloadScene } from './MapStage';

type AnyTile = MapTile | MapContextTile;

interface Props {
  scene: MapScene;
  /** Адрес картинки сцены без слоя и подписи: /api/map/image/<id>?lang=…[&view=wide] */
  imageBase: string;
  center: { q: number; r: number };
  route: { q: number; r: number }[];
  /** Текущий шаг своего слайма (живая карта анимирует ход); null — стоит. */
  motion?: MapMotion | null;
  /** Поправка к Date.now() до часов сервера. */
  offsetMs?: number;
  /** Клик по клетке (null — ходить сейчас нельзя). */
  onPick: ((tile: AnyTile) => void) | null;
  lang: 'ru' | 'en';
  // ── Главный экран сайта (docs/tech/web-client-v2.md): карта на весь экран и слои поверх ──
  /** Карта занимает весь контейнер: окно камеры — размер контейнера (view), без листа бота. */
  fill?: boolean;
  /** Окно камеры в логических px (fill): размер контейнера. */
  view?: Size;
  /** Клик по любой клетке (окно клетки) — вместо подсказки «идти сюда». */
  onCell?: (tile: AnyTile) => void;
  /** Выбранная клетка — рамкой. */
  picked?: { q: number; r: number } | null;
  /** Значки внимания: «q,r» → коды (картинки /ui/att/<код>.png над клеткой). */
  marks?: Record<string, string[]>;
  /** Клетки, где можно заложить постройку (here — клетка слайма). */
  highlight?: { q: number; r: number; here: boolean }[] | null;
  /** Путь до выбранной клетки (до «Идти») — жёлтый пунктир. */
  preview?: { q: number; r: number }[] | null;
  /** Перетаскивание карточки постройки на клетку: клетка под курсором и бросок. */
  onDragCell?: (tile: AnyTile | null) => void;
  onDropCell?: (tile: AnyTile) => void;
  /** Клетка, над которой сейчас перетаскивают карточку. */
  dropAt?: { q: number; r: number } | null;
}

function isInner(t: AnyTile): t is MapTile {
  return 'icons' in t;
}

/** Живой слой: нужен WebGL или canvas 2D и браузер, а не тестовый jsdom. MapPage по нему просит широкую сцену. */
export function canLive(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (/jsdom/i.test(navigator.userAgent)) return false;
  const c = document.createElement('canvas');
  try {
    return Boolean(c.getContext('webgl2') || c.getContext('webgl') || c.getContext('2d'));
  } catch {
    return false;
  }
}

const prefersReduced = (): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function loadImage(src: string): Promise<void> {
  // Запасной режим (без Pixi): картинку целиком загрузить до подмены.
  const img = new Image();
  img.src = src;
  return img.decode().catch(() => undefined);
}

/** Сдвиг пальца/мыши, после которого это уже перетаскивание, а не клик по клетке. */
const DRAG_PX = 6;
/** Колесо: во сколько раз на единицу deltaY. */
const WHEEL_K = 0.0015;

interface Shown { scene: MapScene; center: { q: number; r: number } }

const selfOf = (sc: MapScene): Pt | null => {
  const o = sc.objects.find((x) => x.self);
  return o ? { x: o.x, y: o.y } : null;
};

/** Значок внимания с центром (x, y): медальон /ui/att/<код>.png, нет картинки — кружок с эмодзи, как на обзорной карте. */
function AttMark({ code, x, y }: { code: string; x: number; y: number }) {
  const [failed, setFailed] = useState(false);
  if (!failed) return <image href={`/ui/att/${code}.png`} className="att-mark" x={x - 22} y={y - 22} width={44} height={44} onError={() => setFailed(true)} />;
  const a = ATTENTION[code];
  if (!a) return null;
  return (
    <g className="att-mark">
      <circle cx={x} cy={y} r={18} fill="#fff8e6" stroke={a.color} strokeWidth={3} />
      <text x={x} y={y + 1} fontSize={20} textAnchor="middle" dominantBaseline="middle">{a.icon}</text>
    </g>
  );
}

/**
 * Карта окрестности. Живая (docs/tech/web-client.md §3.5): широкая сцена (радиус 4) на PixiJS —
 * MapStage рисует землю, воду, объекты, слой подписей и погоду; камера (окно VIEW, как лист бота)
 * ведёт за своим слаймом, карту можно таскать, приближать колесом, щипком и кнопками, «🎯» —
 * вернуться к слайму. SVG-гексы для наведения и клика смотрят тем же окном (viewBox). Плашка
 * сезона и рамка листа — поверх камеры. Без WebGL/canvas — картинка целиком, как в боте.
 */
export function MapCanvas({
  scene, imageBase, center, route, motion = null, offsetMs = 0, onPick, lang,
  fill = false, view = VIEW, onCell, picked = null, marks, highlight = null, preview = null, onDragCell, onDropCell, dropAt = null
}: Props) {
  const { t } = useLocale();
  const [live, setLive] = useState<boolean>(canLive);
  const reduced = useMemo(prefersReduced, []);
  const [shown, setShown] = useState<Shown>({ scene, center });
  const stackRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<AnyTile | null>(null);
  const hoverRef = useRef<AnyTile | null>(null);
  hoverRef.current = hover;
  // Pixi нарисовал первую сцену: до того — заставка, картинка целиком.
  const [stageReady, setStageReady] = useState(false);
  const rigRef = useRef<CameraRig | null>(null);
  if (!rigRef.current) rigRef.current = newRig(selfOf(scene), { w: scene.width, h: scene.height }, view);
  const rig = rigRef.current;
  const [follow, setFollow] = useState(true);

  const layerUrl = (sc: MapScene, layer: 'ground' | 'top' | null) => buildLayerUrl(imageBase, sc, layer);

  // Новая сцена: дождаться слоёв и спрайтов, потом показать (без мигания пустой земли); камеру
  // MapStage сдвигает сам — та же точка мира остаётся на месте окна.
  useEffect(() => {
    if (scene.signature === shown.scene.signature) {
      if (scene !== shown.scene) setShown({ scene, center });
      return;
    }
    let cancelled = false;
    const ready = live ? preloadScene(scene, imageBase) : loadImage(layerUrl(scene, null));
    ready.then(() => {
      if (cancelled) return;
      setShown({ scene, center });
      setHover(null);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, live]);

  const sc = shown.scene;
  const size2 = { w: sc.width, h: sc.height };

  /** Камера сдвинулась (кадр Pixi): окно SVG и подсказка — следом, без перерисовки React. */
  const viewRef = useRef(view);
  viewRef.current = view;
  const onCamera = useCallback((cam: Camera) => {
    const v0 = viewRef.current;
    svgRef.current?.setAttribute('viewBox', viewBoxOf(cam, v0));
    const h = hoverRef.current;
    if (h && tipRef.current) {
      const v = sceneToView(cam, h, v0);
      tipRef.current.style.left = `${(v.x / v0.w) * 100}%`;
      tipRef.current.style.top = `${(v.y / v0.h) * 100}%`;
    }
  }, []);

  // ── Ввод: перетаскивание, щипок, колесо, кнопки ──────────────────────────
  const pointers = useRef(new Map<number, Pt>());
  const gesture = useRef({ travel: 0, pinch: 0, suppressClick: false });
  const toView = (e: { clientX: number; clientY: number }): Pt => {
    const r = stackRef.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * view.w, y: ((e.clientY - r.top) / r.height) * view.h };
  };
  const stopFollowing = () => {
    if (rig.follow) { rig.follow = false; setFollow(false); }
    rig.target = null;
  };
  const zoomBy = (factor: number, anchor: Pt | null) => {
    const min = fitZoom(size2, view);
    if (rig.follow) rig.zoom = Math.min(MAX_ZOOM, Math.max(min, rig.zoom * factor));
    else {
      const base = rig.target ?? rig.cam;
      const next = clampCamera(zoomAt(base, factor, anchor ?? { x: view.w / 2, y: view.h / 2 }, view), size2, view);
      if (anchor) { rig.cam = next; rig.target = null; } else rig.target = next;
    }
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!live) return;
    pointers.current.set(e.pointerId, toView(e));
    if (pointers.current.size === 1) gesture.current.travel = 0;
    gesture.current.pinch = 0;
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const p = toView(e);
    pointers.current.set(e.pointerId, p);
    const g = gesture.current;
    if (pointers.current.size === 1) {
      const dx = p.x - prev.x;
      const dy = p.y - prev.y;
      g.travel += Math.hypot(dx, dy);
      if (g.travel < DRAG_PX) return;
      if (!stackRef.current?.hasPointerCapture(e.pointerId)) stackRef.current?.setPointerCapture(e.pointerId);
      stopFollowing();
      rig.cam = clampCamera(panBy(rig.cam, dx, dy), size2, view);
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (g.pinch > 0) zoomBy(dist / g.pinch, rig.follow ? null : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      g.pinch = dist;
      g.travel = DRAG_PX;
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    gesture.current.pinch = 0;
    if (gesture.current.travel >= DRAG_PX) {
      // Отпустили после перетаскивания — это не клик по клетке.
      gesture.current.suppressClick = true;
      window.setTimeout(() => { gesture.current.suppressClick = false; }, 0);
    }
  };

  // Колесо — масштаб (не прокрутка страницы, пока курсор над картой); следуя — вокруг слайма.
  useEffect(() => {
    const el = stackRef.current;
    if (!el || !live) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomBy(Math.exp(-e.deltaY * WHEEL_K), rig.follow ? null : toView(e));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, sc]);

  // «🎯» — снова за слаймом, с тем масштабом, что сейчас на экране.
  const recenter = () => { rig.zoom = (rig.target ?? rig.cam).zoom; rig.follow = true; rig.target = null; setFollow(true); };

  // ── Геометрия для гексов и подсказки ─────────────────────────────────────
  const { size, squash } = sc.hex;
  const all: AnyTile[] = useMemo(() => [...sc.context, ...sc.tiles], [sc]);
  const labelOf = useMemo(() => new Map(sc.labels.map((l) => [l.territoryId, l.text])), [sc]);
  const at = useMemo(() => new Map(all.map((x) => [`${x.q},${x.r}`, x])), [all]);
  const routePts = route.map((c) => at.get(`${c.q},${c.r}`)).filter((x): x is AnyTile => Boolean(x));
  const self = at.get(`${shown.center.q},${shown.center.r}`);
  // Шаг — только пока сцена та, с которой он начался (клетка from — центр показанной сцены).
  const timing = stepTiming(motion);
  const step = timing && motion && motion.from.q === shown.center.q && motion.from.r === shown.center.r
    ? { ...timing, from: motion.from, to: motion.to } : null;
  const livePts = useMemo(() => routePts.map((p) => ({ x: p.x, y: p.y })), [routePts.map((p) => `${p.x},${p.y}`).join(' ')]);

  const info = (x: AnyTile): string[] => {
    const lines = [`${t(`terrain.${x.terrain}`)} (${x.xy.x}, ${x.xy.y})${'flooded' in x && x.flooded ? ' 🌊' : ''}`];
    if (!isInner(x)) return lines;
    const territory = x.territoryId != null ? labelOf.get(x.territoryId) : null;
    if (territory) lines.push(territory);
    if (x.buildings.length) lines.push(x.buildings.map((b) => t(`building.${b.replace(/_site$/, '')}`)).join(', '));
    if (x.slimes) lines.push(t('web.map_slimes', { n: x.slimes }));
    if (x.monsters.length) lines.push(`🐾 ${x.monsters.map((m) => t(`monster.${m}`)).join(', ')}`);
    if (x.boss) lines.push(`⚔️ ${t(`monster.${x.boss.key}`)} ${x.boss.hp}/${x.boss.hpMax}`);
    if (x.icons.length) lines.push(x.icons.map((i) => `${t(`item.${i.resource}`)} — ${t(`world.level_${i.level}`)}`).join(', '));
    return lines;
  };

  const clickable = (x: AnyTile) => Boolean(onPick) && x.passable && !(x.q === shown.center.q && x.r === shown.center.r);
  // В живом режиме окно — камера (view), иначе — вся картинка.
  const cam = rig.cam;
  const viewBox = live ? viewBoxOf(cam, view) : `0 0 ${sc.width} ${sc.height}`;
  const tipAt = hover ? (live ? sceneToView(cam, hover, view) : { x: (hover.x / sc.width) * view.w, y: (hover.y / sc.height) * view.h }) : null;
  const rect = rectOf(cam, view);
  const chromeless = live && !sc.chrome && !fill;
  const key = (q: number, r: number) => `${q},${r}`;
  const highlightSet = useMemo(() => new Map((highlight ?? []).map((c) => [key(c.q, c.r), c.here])), [highlight]);
  const previewPts = (preview ?? []).map((c) => at.get(key(c.q, c.r))).filter((x): x is AnyTile => Boolean(x));
  const pickedTile = picked ? at.get(key(picked.q, picked.r)) : null;
  const dropTile = dropAt ? at.get(key(dropAt.q, dropAt.r)) : null;
  return (
    <div className={`map-wrap${live ? ' map-animated' : ''}`} lang={lang}>
      <div ref={stackRef} className={`map-stack${live ? ' map-camera' : ''}`}
        style={fill ? { width: '100%', height: '100%' } : { aspectRatio: live ? `${view.w} / ${view.h}` : `${sc.width} / ${sc.height}` }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
        {live ? (
          <>
            {/* Заставка до первой сцены Pixi: картинка целиком, кадрированная окном камеры. */}
            {!stageReady && (
              <img src={layerUrl(sc, null)} alt="" className="map-placeholder" draggable={false}
                style={{ width: `${(sc.width / rect.w) * 100}%`, left: `${(-rect.x / rect.w) * 100}%`, top: `${(-rect.y / rect.h) * 100}%` }} />
            )}
            <MapStage scene={sc} imageBase={imageBase} step={step} offsetMs={offsetMs} route={livePts} reduced={reduced}
              rig={rig} view={view} onCamera={onCamera} onReady={() => setStageReady(true)} onFail={() => setLive(false)} />
          </>
        ) : (
          <img src={layerUrl(sc, null)} alt="" className="map-img" draggable={false} />
        )}
        <svg ref={svgRef} className="map-overlay" viewBox={viewBox} preserveAspectRatio="xMidYMid meet">
          {/* Туман войны (GDD §15.6): клетки вне поля зрения рода приглушены. */}
          {sc.tiles.filter((x) => x.fog).map((x) => (
            <polygon key={`fog${x.q},${x.r}`} className="hex fog" points={hexPointsAttr(x.x, x.y, size, squash)} />
          ))}
          {[...highlightSet.entries()].map(([k, here]) => {
            const x = at.get(k);
            return x ? <polygon key={`b${k}`} className={`hex build${here ? ' here' : ''}`} points={hexPointsAttr(x.x, x.y, size * 0.92, squash)} /> : null;
          })}
          {all.map((x) => (
            <polygon key={`${x.q},${x.r}`} points={hexPointsAttr(x.x, x.y, size, squash)} data-cell={`${x.q},${x.r}`}
              className={`hex ${clickable(x) || onCell ? 'go' : ''} ${hover === x ? 'hover' : ''}`}
              onMouseEnter={() => setHover(x)} onMouseLeave={() => setHover((h) => (h === x ? null : h))}
              onDragOver={onDropCell ? (e) => { e.preventDefault(); onDragCell?.(x); } : undefined}
              onDrop={onDropCell ? (e) => { e.preventDefault(); onDragCell?.(null); onDropCell(x); } : undefined}
              onClick={() => {
                if (gesture.current.suppressClick) return;
                if (onCell) onCell(x);
                else if (clickable(x) && onPick) onPick(x);
              }} />
          ))}
          {previewPts.length > 0 && self && (
            <polyline className="route preview" points={[self, ...previewPts].map((p) => `${p.x},${p.y}`).join(' ')} />
          )}
          {pickedTile && <polygon className="hex picked" points={hexPointsAttr(pickedTile.x, pickedTile.y, size, squash)} />}
          {dropTile && <polygon className={`hex drop${highlightSet.has(key(dropTile.q, dropTile.r)) ? ' ok' : ''}`} points={hexPointsAttr(dropTile.x, dropTile.y, size, squash)} />}
          {marks && Object.entries(marks).map(([k, codes]) => {
            const x = at.get(k);
            if (!x || !codes.length) return null;
            return codes.slice(0, 2).map((code, i) => (
              <AttMark key={`m${k}${code}`} code={code} x={x.x + (i - (Math.min(codes.length, 2) - 1) / 2) * 46} y={x.y - size * squash * 1.9 + 22} />
            ));
          })}
          {!live && routePts.length > 0 && self && (
            <polyline className="route" points={[self, ...routePts].map((p) => `${p.x},${p.y}`).join(' ')} />
          )}
          {self && <polygon className="hex self" points={hexPointsAttr(self.x, self.y, size, squash)} />}
        </svg>
      </div>
      {chromeless && (
        <>
          <div className="map-frame" aria-hidden="true" />
          {sc.weather?.lines?.length ? (
            <div className="map-badge">{sc.weather.lines.map((line, i) => <div key={i} className={i ? 'muted' : ''}>{line}</div>)}</div>
          ) : null}
        </>
      )}
      {live && (
        <div className="map-controls">
          <button type="button" className="btn small" title={t('web.map_zoom_in')} aria-label={t('web.map_zoom_in')} onClick={() => zoomBy(ZOOM_STEP, null)}>+</button>
          <button type="button" className="btn small" title={t('web.map_zoom_out')} aria-label={t('web.map_zoom_out')} onClick={() => zoomBy(1 / ZOOM_STEP, null)}>−</button>
          <button type="button" className={`btn small${follow ? ' on' : ''}`} title={t('web.map_follow')} aria-label={t('web.map_follow')} aria-pressed={follow} onClick={recenter}>🎯</button>
        </div>
      )}
      {hover && tipAt && (
        <div ref={tipRef} className="map-tip" style={{ left: `${(tipAt.x / view.w) * 100}%`, top: `${(tipAt.y / view.h) * 100}%` }}>
          {info(hover).map((line, i) => <div key={i}>{line}</div>)}
          {clickable(hover) && <div className="muted">{t('web.map_click_go')}</div>}
        </div>
      )}
    </div>
  );
}
