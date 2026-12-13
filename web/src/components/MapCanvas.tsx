import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MapScene, MapTile, MapContextTile, MapMotion } from '../lib/api';
import { hexPointsAttr } from '../lib/hexmap';
import { useLocale } from '../lib/locale';
import { sceneShift, stepTiming, type Pt } from '../lib/motion';
import { MapStage, layerUrl as buildLayerUrl, preloadScene } from './MapStage';

type AnyTile = MapTile | MapContextTile;

interface Props {
  scene: MapScene;
  /** Адрес картинки сцены без слоя и подписи: /api/map/image/<id>?lang=… */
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
}

function isInner(t: AnyTile): t is MapTile {
  return 'icons' in t;
}

/** Живой слой: нужен WebGL или canvas 2D и браузер, а не тестовый jsdom. */
function canLive(): boolean {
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

const PAN_MS = 700;

interface Shown { scene: MapScene; center: { q: number; r: number } }

/**
 * Карта окрестности. Живая (docs/tech/web-client.md §3.5): слой земли JPEG (?layer=ground) → объекты
 * на PixiJS (MapStage: дыхание, прыжки по пути, пунктир) → слой верха PNG (?layer=top: полоски,
 * погода, подписи, рамка) → SVG с гексами для наведения и клика. Сменилась клетка — новая сцена
 * въезжает со сдвигом, старая уезжает под ней. Без WebGL/canvas — картинка целиком, как в боте.
 */
export function MapCanvas({ scene, imageBase, center, route, motion = null, offsetMs = 0, onPick, lang }: Props) {
  const { t } = useLocale();
  const [live, setLive] = useState<boolean>(canLive);
  const reduced = useMemo(prefersReduced, []);
  const [shown, setShown] = useState<Shown>({ scene, center });
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const [ghost, setGhost] = useState<{ scene: MapScene; shift: Pt } | null>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<AnyTile | null>(null);
  // Pixi нарисовал первую сцену: до того — заставка, картинка целиком.
  const [stageReady, setStageReady] = useState(false);

  const layerUrl = (sc: MapScene, layer: 'ground' | 'top' | null) => buildLayerUrl(imageBase, sc, layer);

  // Новая сцена: дождаться слоёв и спрайтов, потом показать (без мигания пустой земли).
  useEffect(() => {
    if (scene.signature === shown.scene.signature) {
      if (scene !== shown.scene) setShown({ scene, center });
      return;
    }
    let cancelled = false;
    const ready = live ? preloadScene(scene, imageBase) : loadImage(layerUrl(scene, null));
    ready.then(() => {
      if (cancelled) return;
      const prev = shownRef.current.scene;
      const shift = live && !reduced ? sceneShift(prev.tiles, scene.tiles, center) : null;
      setGhost(shift ? { scene: prev, shift } : null);
      setShown({ scene, center });
      setHover(null);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, live]);

  // Проезд: новая сцена от старого места к своему, старая — под ней в ту же сторону.
  useLayoutEffect(() => {
    if (!ghost) return;
    const { width: W, height: H } = shown.scene;
    const pct = (p: Pt, k: number) => `translate(${(p.x / W) * 100 * k}%, ${(p.y / H) * 100 * k}%)`;
    const opts: KeyframeAnimationOptions = { duration: PAN_MS, easing: 'cubic-bezier(.3,.7,.2,1)' };
    const anims = [
      stackRef.current?.animate?.([{ transform: pct(ghost.shift, 1) }, { transform: 'translate(0, 0)' }], opts),
      ghostRef.current?.animate?.([{ transform: 'translate(0, 0)' }, { transform: pct(ghost.shift, -1) }], opts)
    ];
    const done = window.setTimeout(() => setGhost(null), PAN_MS);
    return () => { window.clearTimeout(done); anims.forEach((a) => a?.cancel()); };
  }, [ghost, shown.scene]);

  const sc = shown.scene;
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
  return (
    <div className={`map-wrap${live ? ' map-animated' : ''}`} lang={lang}>
      {ghost && (
        <div ref={ghostRef} className="map-ghost" aria-hidden="true">
          <img src={layerUrl(ghost.scene, 'ground')} alt="" className="map-img" draggable={false} />
          <img src={layerUrl(ghost.scene, 'top')} alt="" className="map-layer" draggable={false} />
        </div>
      )}
      <div ref={stackRef} className="map-stack" style={live ? { aspectRatio: `${sc.width} / ${sc.height}` } : undefined}>
        {live ? (
          <>
            {/* Вся сцена — в Pixi (земля, объекты, верх): подмена за один кадр, без мигания <img>. */}
            {!stageReady && <img src={layerUrl(sc, null)} alt="" className="map-layer" draggable={false} />}
            <MapStage scene={sc} imageBase={imageBase} step={step} offsetMs={offsetMs} route={livePts} reduced={reduced}
              onReady={() => setStageReady(true)} onFail={() => setLive(false)} />
          </>
        ) : (
          <img src={layerUrl(sc, null)} alt="" className="map-img" draggable={false} />
        )}
        <svg className="map-overlay" viewBox={`0 0 ${sc.width} ${sc.height}`} preserveAspectRatio="xMidYMid meet">
          {all.map((x) => (
            <polygon key={`${x.q},${x.r}`} points={hexPointsAttr(x.x, x.y, size, squash)} data-cell={`${x.q},${x.r}`}
              className={`hex ${clickable(x) ? 'go' : ''} ${hover === x ? 'hover' : ''}`}
              onMouseEnter={() => setHover(x)} onMouseLeave={() => setHover((h) => (h === x ? null : h))}
              onClick={() => { if (clickable(x) && onPick) onPick(x); }} />
          ))}
          {!live && routePts.length > 0 && self && (
            <polyline className="route" points={[self, ...routePts].map((p) => `${p.x},${p.y}`).join(' ')} />
          )}
          {self && <polygon className="hex self" points={hexPointsAttr(self.x, self.y, size, squash)} />}
        </svg>
      </div>
      {hover && (
        <div className="map-tip" style={{ left: `${(hover.x / sc.width) * 100}%`, top: `${(hover.y / sc.height) * 100}%` }}>
          {info(hover).map((line, i) => <div key={i}>{line}</div>)}
          {clickable(hover) && <div className="muted">{t('web.map_click_go')}</div>}
        </div>
      )}
    </div>
  );
}
