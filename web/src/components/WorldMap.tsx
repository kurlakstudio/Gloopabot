import { reserveText } from '../lib/items';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, type BuildView, type Config, type Named, type PathPreview, type SlimeView, type WorldChunk } from '../lib/api';
import { countdown } from '../lib/time';
import { useLocale } from '../lib/locale';
import { actionErrorText } from '../lib/actions';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { useAction } from '../lib/useAction';
import { fromWorld, hexDistance, screenToWorld, toWorld, zoomAt, type Camera } from '../lib/worldGeom';
import { ATTENTION, cellAt, drawWorld, RELATION_DOT, type ImageGetter } from '../lib/worldRender';
import { UiIcon } from './UiIcon';
import { Html } from './Html';
import { MapCanvas, canLive } from './MapCanvas';
import { clockOffset } from '../lib/motion';
import type { MapView } from '../lib/api';

/** Куски карты дозапрашиваются, когда камера ушла от центра куска дальше этого числа клеток. */
const REFETCH_STEPS = 6;
const CHUNK_RADIUS = 12;
/** С этого зума видны звери и значки ресурсов; мельче — только ландшафт, постройки и слаймы. */
const DETAIL_ZOOM = 0.55;

/** Загрузчик спрайтов: картинка по ключу и размеру, перерисовка по загрузке (redraw). */
function useSprites(version: string | undefined, redraw: () => void): ImageGetter {
  const cache = useRef(new Map<string, HTMLImageElement | null>());
  return useCallback((assetKey: string, size: number) => {
    const id = `${assetKey}@${size}`;
    // Отдаём картинку только загруженной: недогруженная рисуется пустой, а буфер плитки запомнил бы
    // её навсегда (баг 2026-12-14: земля на карте мира была без текстур).
    if (cache.current.has(id)) { const im = cache.current.get(id); return im && im.complete && im.naturalWidth ? im : null; }
    if (typeof Image === 'undefined') return null;
    const im = new Image();
    cache.current.set(id, im);
    im.onload = redraw;
    im.onerror = () => { cache.current.set(id, null); redraw(); };
    // ui:<группа>/<ключ> — значок интерфейса из web/public/ui (docs/art/ui-assets.md), иначе спрайт карты.
    im.src = assetKey.startsWith('ui:') ? `/ui/${assetKey.slice(3)}.png` : `/api/sprite/${assetKey}.png?s=${size}${version ? `&v=${encodeURIComponent(version)}` : ''}`;
    return im.complete && im.naturalWidth ? im : null;
  }, [version, redraw]);
}

// Карта мира (docs/tech/web-client-v2.md, этапы A–B): на весь экран — панорама, зум, туман войны
// (GDD §15.6), клик по клетке — окно клетки и «Идти сюда» для выбранного слайма. focus — запрос
// «камера к клетке» (полоса слаймов): seq меняется на каждый запрос.
/** Клетка, выбранная в режиме стройки: где, можно ли и стоит ли там слайм. */
export interface BuildPick { q: number; r: number; xy: { x: number; y: number } | null; ok: boolean; here: boolean; quarter: boolean; steps: number; reasons: Record<string, number> }

function WorldOverview({ focus, onOpenBuilding, buildKind = null, onBuildPick, onBuildInfo, onLive }: {
  focus?: { q: number; r: number; seq: number } | null; onOpenBuilding?: (id: number) => void;
  buildKind?: string | null; onBuildPick?: (pick: BuildPick) => void;
  /** Сколько клеток рядом подходит и почему остальные — нет (для панели стройки). */
  onBuildInfo?: (info: { kind: string; count: number; reasons: Record<string, number>; limits: Record<string, number> } | null) => void;
  /** Вернуться к живой окрестности. */
  onLive?: () => void;
}) {
  const { t, lang } = useLocale();
  const { slimeId, setSlimeId } = useSelectedSlime();
  const config = useQuery({ queryKey: ['config'], queryFn: () => api<Config>('/config'), staleTime: Infinity });
  const slimeView = useQuery({ queryKey: ['slime', slimeId], queryFn: () => api<SlimeView>(screenPath('slime', slimeId)) });
  const self = slimeView.data?.slime ?? null;
  const [center, setCenter] = useState<{ q: number; r: number } | null>(null);
  useEffect(() => { if (!center && self) setCenter({ q: self.q, r: self.r }); }, [center, self]);
  const chunk = useQuery({
    queryKey: ['world', center?.q, center?.r, self?.id],
    queryFn: () => api<WorldChunk>(`/world/chunk?q=${center!.q}&r=${center!.r}&radius=${CHUNK_RADIUS}${self ? `&slime=${self.id}` : ''}`),
    enabled: Boolean(center), placeholderData: keepPreviousData
  });
  const action = useAction(slimeId);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [vp, setVp] = useState({ w: 800, h: 600 });
  const [cam, setCam] = useState<Camera>({ x: 0, y: 0, zoom: 0.7 });
  const camInit = useRef(false);
  const [hover, setHover] = useState<{ q: number; r: number } | null>(null);
  const [picked, setPicked] = useState<{ q: number; r: number } | null>(null);
  const [tick, setTick] = useState(0);
  const [beasts, setBeasts] = useState(false); // слой «Звери» (GDD §15.5)
  const redraw = useCallback(() => setTick((n) => n + 1), []);
  const img = useSprites(config.data?.spritesVersion, redraw);

  // Камера — к клетке по запросу полосы слаймов.
  useEffect(() => {
    if (!focus) return;
    const p = toWorld(focus.q, focus.r);
    setCam((c) => ({ ...c, x: p.x, y: p.y }));
  }, [focus?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  // Камера — на выбранного слайма при первом куске.
  useEffect(() => {
    if (camInit.current || !self) return;
    const p = toWorld(self.q, self.r);
    setCam((c) => ({ ...c, x: p.x, y: p.y }));
    camInit.current = true;
  }, [self]);

  // Размер холста — окно целиком.
  useEffect(() => {
    const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Дозапрос куска, когда камера ушла далеко от его центра.
  useEffect(() => {
    if (!center) return;
    const at = fromWorld(cam.x, cam.y);
    if (hexDistance(at, center) > REFETCH_STEPS) setCenter(at);
  }, [cam, center]);

  // Режим стройки: клетки вокруг центра куска, где выбранный вид можно заложить.
  const build = useQuery({
    queryKey: ['build', buildKind, center?.q, center?.r, self?.id],
    queryFn: () => api<BuildView>(`/world/build?kind=${buildKind}&q=${center!.q}&r=${center!.r}${self ? `&slime=${self.id}` : ''}`),
    enabled: Boolean(buildKind && center), placeholderData: keepPreviousData
  });
  const buildCells = buildKind && build.data?.kind === buildKind ? build.data.cells : null;
  useEffect(() => {
    onBuildInfo?.(buildKind && build.data?.kind === buildKind ? { kind: buildKind, count: build.data.cells.length, reasons: build.data.reasons, limits: build.data.limits } : null);
  }, [buildKind, build.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const [dropAt, setDropAt] = useState<{ q: number; r: number } | null>(null);
  const pickBuild = (at: { q: number; r: number }) => {
    const c = buildCells?.find((x) => x.q === at.q && x.r === at.r);
    onBuildPick?.({ q: at.q, r: at.r, xy: c?.xy ?? cellAt(chunk.data ?? null, at.q, at.r)?.xy ?? null, ok: Boolean(c), here: Boolean(c?.here), quarter: Boolean(c?.quarter), steps: c?.steps ?? 0, reasons: build.data?.reasons ?? {} });
  };

  // Путь до выбранной клетки — до нажатия «Идти» (пунктир и время в окне клетки).
  const preview = useQuery({
    queryKey: ['path', self?.id, picked?.q, picked?.r],
    queryFn: () => api<PathPreview>(`/world/path?slime=${self!.id}&q=${picked!.q}&r=${picked!.r}`),
    enabled: Boolean(self && picked && (self.q !== picked.q || self.r !== picked.r)), staleTime: 30000
  });
  const previewPath = picked && preview.data && preview.data.to.q === picked.q && preview.data.to.r === picked.r ? preview.data.path : null;

  const target = self?.activity?.type === 'move' && self.activity.target && typeof self.activity.target === 'object' ? self.activity.target as { q: number; r: number } : null;

  // Кадр.
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(vp.w * dpr)) { cv.width = Math.round(vp.w * dpr); cv.height = Math.round(vp.h * dpr); }
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    drawWorld(ctx, {
      chunk: chunk.data ?? null, cam: { ...cam, zoom: cam.zoom * dpr }, detail: cam.zoom >= DETAIL_ZOOM, vp: { w: vp.w * dpr, h: vp.h * dpr },
      hover, picked, selectedId: self?.id ?? null, target, preview: buildKind ? null : previewPath?.path ?? null, build: buildCells, dropAt, beasts
    }, img);
  }, [chunk.data, cam, vp, hover, picked, self?.id, target, previewPath, buildCells, dropAt, beasts, buildKind, img, tick]);

  // Мышь и пальцы: перетаскивание — панорама, колесо и щипок — зум, клик — клетка.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ moved: boolean; startX: number; startY: number; pinch: number | null }>({ moved: false, startX: 0, startY: 0, pinch: null });
  const cellUnder = (sx: number, sy: number) => { const w = screenToWorld(cam, vp, sx, sy); return fromWorld(w.x, w.y); };
  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    drag.current = { moved: false, startX: e.clientX, startY: e.clientY, pinch: null };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) { setHover(cellUnder(e.clientX, e.clientY)); return; }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (drag.current.pinch) setCam((c) => zoomAt(c, vp, (a.x + b.x) / 2, (a.y + b.y) / 2, dist / drag.current.pinch!));
      drag.current.pinch = dist;
      drag.current.moved = true;
      return;
    }
    if (Math.hypot(e.clientX - drag.current.startX, e.clientY - drag.current.startY) > 5) drag.current.moved = true;
    if (drag.current.moved) setCam((c) => ({ ...c, x: c.x - (e.clientX - prev.x) / c.zoom, y: c.y - (e.clientY - prev.y) / c.zoom }));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0 && !drag.current.moved) {
      const at = cellUnder(e.clientX, e.clientY);
      if (buildKind) pickBuild(at); else setPicked(at);
    }
  };
  // Перетаскивание вида постройки из панели стройки на клетку карты.
  const onDragOver = (e: React.DragEvent) => { if (!buildKind) return; e.preventDefault(); setDropAt(cellUnder(e.clientX, e.clientY)); };
  const onDrop = (e: React.DragEvent) => { if (!buildKind) return; e.preventDefault(); const at = cellUnder(e.clientX, e.clientY); setDropAt(null); pickBuild(at); };
  const onWheel = (e: React.WheelEvent) => setCam((c) => zoomAt(c, vp, e.clientX, e.clientY, e.deltaY < 0 ? 1.12 : 1 / 1.12));

  const centerOnSelf = () => { if (self) { const p = toWorld(self.q, self.r); setCam((c) => ({ ...c, x: p.x, y: p.y })); } };

  return (
    <div className="world">
      <canvas ref={canvasRef} className="world-canvas" style={{ width: vp.w, height: vp.h }} aria-label={t('web.world_title')}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onPointerLeave={() => setHover(null)} onWheel={onWheel} onDragOver={onDragOver} onDrop={onDrop} onDragLeave={() => setDropAt(null)} />
      <div className="world-tools">
        {self && <button type="button" className="btn small" onClick={centerOnSelf} title={t('web.world_center')} aria-label={t('web.world_center')}><UiIcon group="menu2" name="center" emoji="🎯" size={22} /></button>}
        <button type="button" className="btn small" onClick={() => setCam((c) => zoomAt(c, vp, vp.w / 2, vp.h / 2, 1.25))} aria-label="+"><UiIcon group="menu2" name="zoom_in" emoji="＋" size={22} /></button>
        <button type="button" className="btn small" onClick={() => setCam((c) => zoomAt(c, vp, vp.w / 2, vp.h / 2, 0.8))} aria-label="−"><UiIcon group="menu2" name="zoom_out" emoji="－" size={22} /></button>
        <button type="button" className={`btn small${beasts ? ' on' : ''}`} aria-pressed={beasts} onClick={() => setBeasts((v) => !v)} title={t('web.world_beasts_hint')}>{t('map.btn_beasts')}</button>
        <span className="world-chip">{t('web.world_zoom', { n: Math.round(cam.zoom * 100) })}</span>
        {chunk.isFetching && <span className="world-chip">{t('web.loading')}</span>}
        {onLive && <button type="button" className="btn small" onClick={onLive}>{t('web.world_live')}</button>}
      </div>
      {!buildKind && picked && chunk.data && (
        <CellPanel chunk={chunk.data} at={picked} lang={lang} selfId={self?.id ?? null} onClose={() => setPicked(null)}
          path={previewPath} noPath={Boolean(preview.data && !preview.data.path)} onOpenBuilding={onOpenBuilding}
          onSelect={(id) => setSlimeId(id)} onGo={() => action.act({ name: 'move', q: picked.q, r: picked.r })} busy={action.pendingKey != null}
          error={action.error ? actionErrorText(t, action.error.code, action.error.details) : null} />
      )}
      {!chunk.data && <p className="world-loading">{t('web.loading')}</p>}
    </div>
  );
}

type WorldProps = {
  focus?: { q: number; r: number; seq: number } | null; onOpenBuilding?: (id: number) => void;
  buildKind?: string | null; onBuildPick?: (pick: BuildPick) => void;
  onBuildInfo?: (info: { kind: string; count: number; reasons: Record<string, number>; limits: Record<string, number> } | null) => void;
};

/**
 * Карта главного экрана (docs/tech/web-client-v2.md): по умолчанию — живая окрестность выбранного слайма
 * тем же рендером, что у бота (слои земли и верха с сервера, объекты на PixiJS — дыхание, шаги, звери,
 * погода, вода; docs/tech/web-client.md §3.5), на весь экран; «🌍 Обзор мира» — карта мира кусками.
 */
export function WorldMap(props: WorldProps) {
  const [overview, setOverview] = useState(false);
  const live = useMemo(canLive, []);
  if (overview || !live) return <WorldOverview {...props} onLive={live ? () => setOverview(false) : undefined} />;
  return <LiveWorld {...props} onOverview={() => setOverview(true)} />;
}

/** Задержка перечитывания окрестности после прихода на клетку (как MapPage). */
const ARRIVAL_REFETCH_MS = 600;

function LiveWorld({ onOpenBuilding, buildKind = null, onBuildPick, onBuildInfo, onOverview }: WorldProps & { onOverview: () => void }) {
  const { t, lang } = useLocale();
  const { slimeId, setSlimeId } = useSelectedSlime();
  const slimeView = useQuery({ queryKey: ['slime', slimeId], queryFn: () => api<SlimeView>(screenPath('slime', slimeId)) });
  const self = slimeView.data?.slime ?? null;
  const map = useQuery({
    queryKey: ['map', self?.id ?? slimeId, lang, 'wide'],
    queryFn: () => api<MapView>(`${screenPath('map', self?.id ?? slimeId)}?lang=${lang}&view=wide`),
    placeholderData: keepPreviousData
  });
  const m = map.data;
  const cell = m?.cell ?? null;
  // Данные клеток (окно клетки, значки внимания, туман) — тем же куском, что у обзора, вокруг слайма.
  const chunk = useQuery({
    queryKey: ['world', cell?.q, cell?.r, self?.id],
    queryFn: () => api<WorldChunk>(`/world/chunk?q=${cell!.q}&r=${cell!.r}&radius=6${self ? `&slime=${self.id}` : ''}`),
    enabled: Boolean(cell), placeholderData: keepPreviousData
  });
  const action = useAction(slimeId);

  // Шаг кончается — перечитать окрестность чуть позже прихода (новая клетка — новая сцена).
  const arrivesAt = m?.motion?.arrivesAt;
  const offsetMs = m ? clockOffset(m.now, map.dataUpdatedAt) : 0;
  const offsetRef = useRef(offsetMs);
  offsetRef.current = offsetMs;
  const refetch = map.refetch;
  useEffect(() => {
    if (!arrivesAt) return;
    const delay = Date.parse(arrivesAt) - (Date.now() + offsetRef.current) + ARRIVAL_REFETCH_MS;
    const id = window.setTimeout(() => { refetch(); }, Math.max(ARRIVAL_REFETCH_MS, delay));
    return () => window.clearTimeout(id);
  }, [arrivesAt, refetch]);

  // Окно камеры — весь экран.
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ w: 1200, h: 800 });
  useEffect(() => {
    const el = host.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => {
      const w = Math.max(320, Math.round(e.contentRect.width));
      const h = Math.max(320, Math.round(e.contentRect.height));
      setView((v) => (v.w === w && v.h === h ? v : { w, h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const [picked, setPicked] = useState<{ q: number; r: number } | null>(null);
  const [dropAt, setDropAt] = useState<{ q: number; r: number } | null>(null);
  const preview = useQuery({
    queryKey: ['path', self?.id, picked?.q, picked?.r],
    queryFn: () => api<PathPreview>(`/world/path?slime=${self!.id}&q=${picked!.q}&r=${picked!.r}`),
    enabled: Boolean(self && picked && !buildKind && (self.q !== picked.q || self.r !== picked.r)), staleTime: 30000
  });
  const previewPath = picked && preview.data && preview.data.to.q === picked.q && preview.data.to.r === picked.r ? preview.data.path : null;

  // Режим стройки — клетки вокруг слайма, где выбранный вид можно заложить.
  const build = useQuery({
    queryKey: ['build', buildKind, cell?.q, cell?.r, self?.id],
    queryFn: () => api<BuildView>(`/world/build?kind=${buildKind}&q=${cell!.q}&r=${cell!.r}${self ? `&slime=${self.id}` : ''}`),
    enabled: Boolean(buildKind && cell), placeholderData: keepPreviousData
  });
  const buildCells = buildKind && build.data?.kind === buildKind ? build.data.cells : null;
  useEffect(() => {
    onBuildInfo?.(buildKind && build.data?.kind === buildKind ? { kind: buildKind, count: build.data.cells.length, reasons: build.data.reasons, limits: build.data.limits } : null);
  }, [buildKind, build.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickBuild = (at: { q: number; r: number }) => {
    const c = buildCells?.find((x) => x.q === at.q && x.r === at.r);
    onBuildPick?.({ q: at.q, r: at.r, xy: c?.xy ?? cellAt(chunk.data ?? null, at.q, at.r)?.xy ?? null, ok: Boolean(c), here: Boolean(c?.here), quarter: Boolean(c?.quarter), steps: c?.steps ?? 0, reasons: build.data?.reasons ?? {} });
  };

  // Значки внимания по клеткам: свои постройки и свои слаймы (чужим — нет).
  const marks = useMemo(() => {
    const out: Record<string, string[]> = {};
    const add = (q: number, r: number, codes: string[]) => { if (codes.length) { const k = `${q},${r}`; out[k] = [...new Set([...(out[k] ?? []), ...codes])]; } };
    for (const b of chunk.data?.buildings ?? []) if (b.own) add(b.q, b.r, b.attention);
    for (const s of chunk.data?.slimes ?? []) if (s.own) add(s.q, s.r, s.attention);
    return out;
  }, [chunk.data]);

  if (map.isError) return <div className="world"><p className="world-loading">{t('web.error', { code: (map.error as Error).message })}</p></div>;
  const imageBase = m?.scene && m.slime ? `/api/map/image/${m.slime.id}?lang=${lang}&view=wide` : null;
  const has = (name: string) => Boolean(m?.actions.some((a) => a.name === name));
  return (
    <div className="world live-world" ref={host}>
      {m?.description ? (
        <section className="world-a11y game-card" aria-label={t('web.map_a11y')}>
          {m.description.map((line, i) => (line ? <Html key={i} text={line} /> : <br key={i} />))}
        </section>
      ) : m?.scene && imageBase && cell ? (
        <MapCanvas fill view={view} scene={m.scene} imageBase={imageBase} center={{ q: cell.q, r: cell.r }} route={m.route ?? []} lang={lang}
          motion={m.motion ?? null} offsetMs={offsetMs}
          onPick={has('move') ? (tile) => action.act({ name: 'move', q: tile.q, r: tile.r }) : null}
          onCell={(tile) => (buildKind ? pickBuild(tile) : setPicked({ q: tile.q, r: tile.r }))}
          picked={buildKind ? null : picked} marks={marks} highlight={buildCells} preview={buildKind ? null : previewPath?.path ?? null}
          onDragCell={buildKind ? (tile) => setDropAt(tile ? { q: tile.q, r: tile.r } : null) : undefined}
          onDropCell={buildKind ? (tile) => pickBuild(tile) : undefined} dropAt={dropAt} />
      ) : <p className="world-loading">{t('web.loading')}</p>}
      <div className="world-tools live">
        <button type="button" className="btn small" onClick={onOverview}>{t('web.world_overview')}</button>
        {map.isFetching && <span className="world-chip">{t('web.loading')}</span>}
      </div>
      {!buildKind && picked && chunk.data && (
        <CellPanel chunk={chunk.data} at={picked} lang={lang} selfId={self?.id ?? null} onClose={() => setPicked(null)}
          path={previewPath} noPath={Boolean(preview.data && !preview.data.path)} onOpenBuilding={onOpenBuilding}
          onSelect={(id) => setSlimeId(id)} onGo={() => action.act({ name: 'move', q: picked.q, r: picked.r })} busy={action.pendingKey != null}
          error={action.error ? actionErrorText(t, action.error.code, action.error.details) : null} />
      )}
    </div>
  );
}

const pick = (lang: 'ru' | 'en', n: Named | { ru: string | null; en: string | null } | undefined) => (n ? (lang === 'en' ? n.en || n.ru : n.ru || n.en) || '—' : '—');

/** Окно клетки: ландшафт и территория; в поле зрения — ресурсы, звери, боссы, постройки, слаймы. */
function CellPanel({ chunk, at, lang, selfId, onClose, onSelect, onGo, busy, error, path, noPath, onOpenBuilding }: {
  chunk: WorldChunk; at: { q: number; r: number }; lang: 'ru' | 'en'; selfId: number | null;
  onClose: () => void; onSelect: (id: number) => void; onGo: () => void; busy: boolean; error: string | null;
  path: PathPreview['path']; noPath: boolean; onOpenBuilding?: (id: number) => void;
}) {
  const { t } = useLocale();
  const cell = cellAt(chunk, at.q, at.r);
  const here = useMemo(() => ({
    buildings: chunk.buildings.filter((b) => b.q === at.q && b.r === at.r),
    slimes: chunk.slimes.filter((s) => s.q === at.q && s.r === at.r),
    bosses: chunk.bosses.filter((b) => b.q === at.q && b.r === at.r)
  }), [chunk, at]);
  if (!cell) return null;
  const self = chunk.slimes.find((s) => s.id === selfId);
  const isHere = self && self.q === at.q && self.r === at.r;
  return (
    <aside className="world-panel game-card" aria-live="polite">
      <div className="scenario-head">
        <h4>{t(`terrain.${cell.terrain}`)} ({cell.xy.x}, {cell.xy.y})</h4>
        <button type="button" className="btn small" onClick={onClose} aria-label={t('web.afk_cancel')}>✕</button>
      </div>
      <p className="muted">{cell.territoryId != null ? pick(lang, chunk.territories[cell.territoryId]) : '—'}{cell.territoryId != null && chunk.territories[cell.territoryId]?.starter ? ` · ${t('slime.starter_zone')}` : ''}</p>
      {!cell.seen && <p className="hint">{t('web.world_fog', { n: chunk.visionRadius })}</p>}
      {!!cell.habitat?.length && <p>{t('web.world_habitat')}: {cell.habitat.map((m) => t(`monster.${m}`)).join(', ')}</p>}
      {cell.seen && (
        <>
          {!!cell.resources?.length && <p>{t('web.resources')}: {cell.resources.map((r) => reserveText(t, r.key, r.level, r.max ? { amount: r.amount ?? 0, max: r.max } : null)).join('; ')}</p>}
          {!!cell.monsters?.length && <p>{t('web.monsters')}: {cell.monsters.map((m) => t(`monster.${m}`)).join(', ')}</p>}
          {here.bosses.map((b) => <p key={b.id}>👹 {b.ruins ? t('monster.ruin_guardian') : t(`monster.${b.key}`)} ❤️ {b.hp}/{b.hpMax}</p>)}
        </>
      )}
      {here.buildings.map((b) => (
        <div key={b.id} className="world-row">
          <span>🏠 {t(`building.${b.look ?? b.kind}`)}{b.status === 'site' ? ` ${t('slimes.building_site')}` : ''} · {b.own ? t('slimes.house_own') : `${b.relation ? `${RELATION_DOT[b.relation]} ` : ''}${t(b.relation === 'ally' || b.relation === 'enemy' ? `a11y.building_${b.relation}` : 'a11y.theirs')}`}</span>
          {onOpenBuilding && <button type="button" className="btn small" onClick={() => onOpenBuilding(b.id)}>{t('web.world_open')}</button>}
          {b.attention.map((a) => <span key={a} className="world-att">{ATTENTION[a]?.icon} {t(`web.att_${a}`)}</span>)}
        </div>
      ))}
      {here.slimes.map((s) => (
        <p key={s.id}>
          {RELATION_DOT[s.relation]}{s.outlaw ? ' ☠️' : ''} {s.emoji ? `${s.emoji} ` : ''}{s.name}{!s.own ? ` · ${s.houseName ?? t('common.house_nameless')}` : ''}
          {s.own && s.id !== selfId && <> <button type="button" className="btn small" onClick={() => onSelect(s.id)}>{t('web.world_select')}</button></>}
          {s.attention.map((a) => <span key={a} className="world-att">{ATTENTION[a]?.icon} {t(`web.att_${a}`)}</span>)}
        </p>
      ))}
      {self && !isHere && path && <p className="muted">{t('web.world_path', { n: path.steps, time: countdown(new Date(Date.now() + path.ms).toISOString()) })}</p>}
      {self && !isHere && noPath && <p className="err">{t('move.error_no_path')}</p>}
      {self && !isHere && !noPath && <button type="button" className="btn action" disabled={busy} onClick={onGo}>{t('web.world_go', { name: self.name })}</button>}
      {error && <p className="err" role="alert">{error}</p>}
    </aside>
  );
}
