// Отрисовка карты мира v2 на Canvas 2D (docs/tech/web-client-v2.md §6): те же ассеты и размеры, что у
// серверного рендера бота (docs/art/map-assets.md). Плитки ландшафта рисуются один раз в буфер на вид
// местности (верх — текстура сверху, сжатая; боковые грани — цвет), туман — затемнённый вариант той же
// плитки без объектов (GDD §15.6). Нет картинки — цветная заливка или кружок.

import type { WorldChunk, WorldCell, WorldSlime, Relation } from './api';
import { S, SQ, SIDE, SQRT3, hexCorners, key, NEIGHBOURS, MOUND, moundLift, moundVariant, groundLine, toWorld, worldToScreen, type Camera, type Viewport } from './worldGeom';

// Зеркало src/constants/map-render.js (TERRAIN_COLORS, TERRAIN_SIDE, SIDE_COLORS, OBJECT_SIZE).
const TERRAIN_COLORS: Record<string, string> = {
  field: '#f0cd66', meadow: '#8fd36e', coast: '#e8d8a8', riverbank: '#a9c98a', grove: '#52ad6c',
  hill: '#c9b18a', foothill: '#b39c80', floodplain: '#9cc48a', marsh: '#87a976', river: '#4ea6e0',
  mountain: '#9a958e', sea: '#2f7fc4'
};
const TERRAIN_SIDE: Record<string, string> = { foothill: 'rock', mountain: 'rock', river: 'water', sea: 'water' };
const SIDE_COLORS: Record<string, string> = { earth: '#8a6a48', rock: '#7d7670', water: '#2d6fa8' };
const SIZE = { building: 120, boss: 100, monster: 55, self: 70, slime: 56, other: 40, resource: 26 };
/** Опора спрайта 512×512: низ-центр ≈ (256, 470) — доля высоты. */
const ANCHOR_Y = 470 / 512;

export type ImageGetter = (assetKey: string, size: number) => HTMLImageElement | null;

const tileCache = new Map<string, HTMLCanvasElement>();

/** Буфер плитки: верх гекса с текстурой и две видимые боковые грани; fog — затемнённая. */
function tile(terrain: string, flooded: boolean, fog: boolean, img: ImageGetter): HTMLCanvasElement | null {
  const tex = img(`terrain/${terrain}`, 256);
  const loaded = Boolean(tex && tex.complete && tex.naturalWidth);
  const id = `${terrain}|${flooded}|${fog}|${loaded ? 1 : 0}`;
  const cached = tileCache.get(id);
  if (cached) return cached;
  if (typeof document === 'undefined') return null;
  const w = Math.ceil(S * SQRT3) + 2;
  const h = Math.ceil(2 * S * SQ + SIDE) + 2;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const cx = w / 2;
  const cy = S * SQ + 1;
  const pts = hexCorners(S + 0.8).map((p) => ({ x: p.x + cx, y: p.y + cy }));
  // Боковые грани: рёбра 1–2–3–4 (правый-нижний, нижний, левый-нижний) вниз на SIDE.
  const side = SIDE_COLORS[TERRAIN_SIDE[terrain] ?? 'earth'];
  for (const [a, b, shade] of [[1, 2, 0.75], [2, 3, 0.6], [3, 4, 0.85]] as [number, number, number][]) {
    ctx.beginPath();
    ctx.moveTo(pts[a].x, pts[a].y); ctx.lineTo(pts[b].x, pts[b].y);
    ctx.lineTo(pts[b].x, pts[b].y + SIDE); ctx.lineTo(pts[a].x, pts[a].y + SIDE);
    ctx.closePath();
    ctx.fillStyle = side; ctx.fill();
    ctx.fillStyle = `rgba(0,0,0,${1 - shade})`; ctx.fill();
  }
  ctx.save();
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle = TERRAIN_COLORS[terrain] ?? '#999';
  ctx.fillRect(0, 0, w, h);
  if (loaded && tex) {
    // Текстура сверху, сжатая по вертикали, как у сервера.
    ctx.drawImage(tex, cx - S, cy - S * SQ, 2 * S, 2 * S * SQ);
  }
  if (flooded) { ctx.fillStyle = 'rgba(78,166,224,0.35)'; ctx.fillRect(0, 0, w, h); }
  // Свет сверху-слева и лёгкая сетка.
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, 'rgba(255,255,240,0.12)'); g.addColorStop(1, 'rgba(0,0,0,0.12)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  ctx.restore();
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.strokeStyle = 'rgba(40,30,20,0.18)'; ctx.lineWidth = 1.2; ctx.stroke();
  if (fog) {
    // Туман войны: ландшафт виден, но приглушён (GDD §15.6).
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = 'rgba(46,52,70,0.55)';
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
  }
  if (loaded) tileCache.set(id, c); // без текстуры не кэшируем: дорисуем, когда загрузится
  return c;
}

const moundCache = new Map<string, HTMLCanvasElement>();

/** Буфер холма: форма и свет — от hills/*.png, цвет — от текстуры клетки (как hillImage сервера). */
function mound(terrain: string, variant: number, fog: boolean, img: ImageGetter): HTMLCanvasElement | null {
  const m = MOUND[terrain];
  const id = `${terrain}|${variant}|${fog}`;
  const cached = moundCache.get(id);
  if (cached) return cached;
  const src = img(`hills/${terrain}_${variant}`, 256);
  const tex = img(`terrain/${terrain}`, 256);
  if (!src || !tex || typeof document === 'undefined') return null;
  const w = Math.round(S * SQRT3 * m.width);
  const h = Math.round((src.naturalHeight / src.naturalWidth) * w);
  const canvas = () => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const out = canvas();
  const o = out.getContext('2d');
  const ground = canvas();
  const g = ground.getContext('2d');
  if (!o || !g) return null;
  o.drawImage(src, 0, 0, w, h);
  g.drawImage(tex, 0, 0, w, h);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(src, 0, 0, w, h);
  for (const [mode, alpha] of [['color', m.tint], ['soft-light', m.tint * 0.6]] as [GlobalCompositeOperation, number][]) {
    o.globalCompositeOperation = mode; o.globalAlpha = alpha;
    o.drawImage(ground, 0, 0);
  }
  o.globalAlpha = 1;
  o.globalCompositeOperation = 'destination-in';
  o.drawImage(src, 0, 0, w, h);
  // Светлый левый склон, тёмный правый; туман — как у плитки.
  o.globalCompositeOperation = 'source-atop';
  const side = o.createLinearGradient(0, 0, w, 0);
  side.addColorStop(0, 'rgba(255,250,220,0.28)'); side.addColorStop(0.45, 'rgba(255,250,220,0.05)');
  side.addColorStop(0.7, 'rgba(40,25,10,0.12)'); side.addColorStop(1, 'rgba(40,25,10,0.4)');
  o.fillStyle = side; o.fillRect(0, 0, w, h);
  if (fog) { o.fillStyle = 'rgba(46,52,70,0.55)'; o.fillRect(0, 0, w, h); }
  moundCache.set(id, out);
  return out;
}

function sprite(ctx: CanvasRenderingContext2D, img: HTMLImageElement | null, x: number, y: number, width: number, fallback: string, label?: string) {
  if (img && img.naturalWidth) {
    const h = width * (img.naturalHeight / img.naturalWidth);
    ctx.drawImage(img, x - width / 2, y - h * ANCHOR_Y, width, h);
    return;
  }
  ctx.beginPath();
  ctx.arc(x, y - width * 0.35, width * 0.32, 0, Math.PI * 2);
  ctx.fillStyle = fallback; ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
  if (label) { ctx.fillStyle = '#fff'; ctx.font = `${Math.round(width * 0.3)}px sans-serif`; ctx.textAlign = 'center'; ctx.fillText(label, x, y - width * 0.25); }
}

function hpBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, share: number) {
  ctx.fillStyle = 'rgba(20,15,10,0.7)'; ctx.fillRect(x - w / 2 - 1, y - 1, w + 2, 7);
  ctx.fillStyle = share > 0.5 ? '#6fcf5a' : share > 0.25 ? '#f0b43c' : '#e0574a';
  ctx.fillRect(x - w / 2, y, w * Math.max(0, Math.min(1, share)), 5);
}

/** Значки «внимание» (docs/tech/web-client-v2.md §3): код → эмодзи и цвет кружка. */
export const ATTENTION: Record<string, { icon: string; color: string }> = {
  neglected: { icon: '🕸', color: '#b8432f' }, stalled: { icon: '📦', color: '#d08a2a' }, applications: { icon: '📝', color: '#3f7fd0' },
  debt: { icon: '🪙', color: '#b8432f' }, storage_full: { icon: '🈵', color: '#d08a2a' }, revenue: { icon: '💰', color: '#3a9a5a' },
  dead: { icon: '💀', color: '#5a4a5a' }, fight: { icon: '⚔️', color: '#e0574a' }, exhausted: { icon: '😵', color: '#d08a2a' }, idle: { icon: '💤', color: '#7a8aa0' }
};

function bubble(ctx: CanvasRenderingContext2D, x: number, y: number, codes: string[], img?: ImageGetter) {
  codes.slice(0, 2).forEach((code, i) => {
    const a = ATTENTION[code];
    if (!a) return;
    const bx = x + (i - (Math.min(codes.length, 2) - 1) / 2) * 30;
    // Медальон из набора интерфейса (docs/art/ui-assets.md, группа att); нет картинки — кружок с эмодзи.
    const medal = img?.(`ui:att/${code}`, 128);
    if (medal) { ctx.drawImage(medal, bx - 17, y - 17, 34, 34); return; }
    ctx.beginPath(); ctx.arc(bx, y, 14, 0, Math.PI * 2);
    ctx.fillStyle = '#fff8e6'; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = a.color; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(bx - 5, y + 12); ctx.lineTo(bx, y + 20); ctx.lineTo(bx + 5, y + 12); ctx.closePath();
    ctx.fillStyle = a.color; ctx.fill();
    ctx.font = '16px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(a.icon, bx, y + 1);
    ctx.textBaseline = 'alphabetic';
  });
}

/** Пунктир пути по центрам клеток, на холме — по склону: от слайма через клетки пути. */
function route(ctx: CanvasRenderingContext2D, from: { q: number; r: number }, path: { q: number; r: number }[], color: string, terrainAt: (q: number, r: number) => string | undefined) {
  if (!path.length) return;
  ctx.save();
  ctx.setLineDash([14, 10]); ctx.lineWidth = 5; ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(20,15,10,0.45)';
  const draw = () => {
    ctx.beginPath();
    path.forEach((c, i) => groundLine(i ? path[i - 1] : from, c, terrainAt).forEach((p, j) => (i || j ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))));
    ctx.stroke();
  };
  ctx.lineWidth = 7; draw();
  ctx.strokeStyle = color; ctx.lineWidth = 4; draw();
  ctx.restore();
}

export interface DrawState { chunk: WorldChunk | null; cam: Camera; detail: boolean; vp: Viewport; hover: { q: number; r: number } | null; picked: { q: number; r: number } | null; selectedId: number | null; target: { q: number; r: number } | null; preview: { q: number; r: number }[] | null; build?: { q: number; r: number; here: boolean }[] | null; dropAt?: { q: number; r: number } | null; beasts?: boolean }

/** Цвета слаймов (GDD §15.5): кружок в тексте и запасной цвет фигуры. */
export const RELATION_DOT: Record<Relation, string> = { own: '🔵', ally: '🟢', stranger: '🟡', enemy: '🔴' };
const RELATION_COLOR: Record<Relation, string> = { own: '#4f8fe0', ally: '#4cc35a', stranger: '#f5cf3a', enemy: '#d8342c' };
/** Картинка слайма: свой — по характеру, чужой — по отношению. */
/** Флажок у чужой постройки — цвет отношения (GDD §15.5), как на картинке бота. */
function flag(ctx: CanvasRenderingContext2D, x: number, y: number, h: number, color: string) {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#3b2a1a';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - h); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x, y - h); ctx.lineTo(x + h * 0.6, y - h * 0.78); ctx.lineTo(x, y - h * 0.56); ctx.closePath();
  ctx.fillStyle = color; ctx.fill();
  ctx.lineWidth = 2; ctx.stroke();
  ctx.restore();
}

export function slimeSprite(s: Pick<WorldSlime, 'relation' | 'temperament'>): string {
  if (s.relation !== 'own') return `slimes/${s.relation}`;
  return s.temperament ? `slimes/own_${s.temperament}` : 'slimes/house';
}

export type RoadKind = 'ready' | 'broken' | 'building';
/** Вид дороги на карте (GDD §3.9.10). */
export function roadKind(rd: { broken: boolean; building?: boolean }): RoadKind { return rd.building ? 'building' : rd.broken ? 'broken' : 'ready'; }

/** Слой «Звери» (GDD §15.5): кто водится на клетке — в поле зрения по факту, в тумане по ареалу. */
export function beastsOf(c: WorldCell): string[] { return (c.seen ? c.monsters : c.habitat) ?? []; }

/** Нарисовать кадр. Порядок: плитки сзади вперёд, границы территорий, объекты по глубине, выделение. */
export function drawWorld(ctx: CanvasRenderingContext2D, st: DrawState, img: ImageGetter): void {
  const { cam, vp, chunk } = st;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#1c2230';
  ctx.fillRect(0, 0, vp.w, vp.h);
  if (!chunk) return;
  ctx.setTransform(cam.zoom, 0, 0, cam.zoom, vp.w / 2 - cam.x * cam.zoom, vp.h / 2 - cam.y * cam.zoom);
  const cells = [...chunk.cells].sort((a, b) => a.r - b.r || a.q - b.q);
  const byKey = new Map(cells.map((c) => [key(c.q, c.r), c]));
  const halfW = vp.w / 2 / cam.zoom + S * 2;
  const halfH = vp.h / 2 / cam.zoom + S * 2;
  const onScreen = (x: number, y: number) => Math.abs(x - cam.x) < halfW && Math.abs(y - cam.y) < halfH;

  for (const c of cells) {
    const p = toWorld(c.q, c.r);
    if (!onScreen(p.x, p.y)) continue;
    const t = tile(c.terrain, c.flooded, !c.seen, img);
    if (t) ctx.drawImage(t, p.x - t.width / 2, p.y - S * SQ - 1);
  }

  // Холмы и предгорья — после всех плиток: склоны шире клетки и ложатся на соседей.
  for (const c of cells) {
    const m = MOUND[c.terrain];
    const p = toWorld(c.q, c.r);
    if (!m || !onScreen(p.x, p.y)) continue;
    const im = mound(c.terrain, moundVariant(c.q, c.r, m.variants), !c.seen, img);
    if (im) ctx.drawImage(im, p.x - im.width / 2, p.y + S * SQ * 0.58 - im.height);
  }
  const terrainAt = (q: number, r: number) => byKey.get(key(q, r))?.terrain;
  /** Высота земли в точке (dx, dy) клетки: объекты на холме стоят на склоне. */
  const lift = (q: number, r: number, dx = 0, dy = 0) => moundLift(terrainAt(q, r), dx, dy);

  // Мощёные дороги (GDD §3.9.10): полотно и булыжники; разрушенная — редкие обломки; строящаяся —
  // земляная колея с редкими камнями. Зеркало drawRoads сервера.
  const roads = (chunk.roads ?? []).map((rd) => ({ kind: roadKind(rd), points: groundLine(rd.a, rd.b, terrainAt), a: toWorld(rd.a.q, rd.a.r), b: toWorld(rd.b.q, rd.b.r) }))
    .filter(({ a, b }) => onScreen(a.x, a.y) || onScreen(b.x, b.y));
  const passes: [RoadKind, string, number, number[], number][] = [
    ['building', '#5b4a39', 18, [], 0], ['building', '#a07a50', 14, [], 0],
    ['building', '#5b4a39', 9, [9, 17], -7], ['building', '#cfc8ba', 7, [7, 19], -8],
    ['broken', '#5b4a39', 16, [11, 9], 1], ['broken', '#b3aa9c', 11, [7, 13], -1],
    ['ready', '#5b4a39', 20, [], 0], ['ready', '#a79f93', 15, [], 0], ['ready', '#cfc8ba', 10, [6, 3], 0]
  ];
  ctx.lineJoin = 'round';
  for (const [kind, color, width, dash, offset] of roads.length ? passes : []) {
    ctx.lineCap = dash.length ? 'butt' : 'round';
    ctx.setLineDash(dash);
    ctx.lineDashOffset = offset;
    ctx.strokeStyle = color; ctx.lineWidth = width;
    ctx.beginPath();
    for (const rd of roads) if (rd.kind === kind) rd.points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
  }
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.setLineDash([]);
  ctx.lineDashOffset = 0;

  // Границы территорий: пунктир на ребре к клетке другой территории (видно и в тумане — политическая карта).
  const corners = hexCorners(S);
  ctx.setLineDash([9, 6]);
  ctx.strokeStyle = 'rgba(184,67,47,0.5)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (const c of cells) {
    const p = toWorld(c.q, c.r);
    if (!onScreen(p.x, p.y)) continue;
    for (const n of NEIGHBOURS) {
      const o = byKey.get(key(c.q + n.dq, c.r + n.dr));
      if (!o || o.territoryId === c.territoryId || (n.dq < 0 || (n.dq === 0 && n.dr < 0))) continue;
      const [a, b] = n.edge;
      ctx.moveTo(p.x + corners[a].x, p.y + corners[a].y);
      ctx.lineTo(p.x + corners[b].x, p.y + corners[b].y);
    }
  }
  ctx.stroke();
  ctx.setLineDash([]);

  // Значки ресурсов у переднего края видимых клеток.
  for (const c of cells) {
    if (!st.detail || !c.seen || !c.resources?.length) continue;
    const p = toWorld(c.q, c.r);
    if (!onScreen(p.x, p.y)) continue;
    c.resources.slice(0, 3).forEach((res, i, arr) => {
      const x = p.x + (i - (arr.length - 1) / 2) * 30;
      const y = p.y + S * SQ * 0.62;
      const im = img(`resources/${res.key}`, 64);
      ctx.globalAlpha = res.level === 'out_of_season' || res.level === 'low' ? 0.45 : 1;
      if (im && im.naturalWidth) ctx.drawImage(im, x - SIZE.resource / 2, y - SIZE.resource / 2, SIZE.resource, SIZE.resource);
      ctx.globalAlpha = 1;
    });
  }

  // Слой «Звери»: значки всех видов клетки, и в тумане.
  if (st.beasts) {
    for (const c of cells) {
      const kinds = beastsOf(c);
      const p = toWorld(c.q, c.r);
      if (!kinds.length || !onScreen(p.x, p.y)) continue;
      const w = S * (kinds.length > 2 ? 0.52 : 0.68);
      kinds.forEach((m, i) => {
        const im = img(`monsters/${m}`, 128);
        if (!im || !im.naturalWidth) return;
        const h = w * (im.naturalHeight / im.naturalWidth);
        ctx.drawImage(im, p.x + (i - (kinds.length - 1) / 2) * w - w / 2, p.y - h / 2, w, h);
      });
    }
  }

  // Режим стройки: клетки, где можно заложить, — зелёные; клетка слайма — ярче; клетка под курсором при перетаскивании.
  if (st.build?.length) {
    for (const c of st.build) {
      const p = toWorld(c.q, c.r);
      if (!onScreen(p.x, p.y)) continue;
      ctx.beginPath();
      corners.forEach((v, i) => (i ? ctx.lineTo(p.x + v.x * 0.92, p.y + v.y * 0.92) : ctx.moveTo(p.x + v.x * 0.92, p.y + v.y * 0.92)));
      ctx.closePath();
      ctx.fillStyle = c.here ? 'rgba(47,199,154,0.45)' : 'rgba(111,207,90,0.28)';
      ctx.fill();
      ctx.strokeStyle = c.here ? '#2fc79a' : 'rgba(111,207,90,0.9)'; ctx.lineWidth = c.here ? 4 : 2.5; ctx.stroke();
    }
  }
  if (st.dropAt) {
    const p = toWorld(st.dropAt.q, st.dropAt.r);
    ctx.beginPath();
    corners.forEach((v, i) => (i ? ctx.lineTo(p.x + v.x, p.y + v.y) : ctx.moveTo(p.x + v.x, p.y + v.y)));
    ctx.closePath();
    const ok = st.build?.some((c) => c.q === st.dropAt!.q && c.r === st.dropAt!.r);
    ctx.strokeStyle = ok ? '#ffd34d' : '#e0574a'; ctx.lineWidth = 5; ctx.stroke();
  }

  // Пути своих слаймов в дороге — пунктир (выбранный ярче), путь-предпросмотр до клика «Идти».
  for (const s of chunk.slimes) {
    if (!s.own || !s.route?.length) continue;
    route(ctx, s, s.route, s.id === st.selectedId ? '#2fc79a' : 'rgba(79,143,224,0.8)', terrainAt);
  }
  const me = chunk.slimes.find((s) => s.id === st.selectedId);
  if (me && st.preview?.length) route(ctx, me, st.preview, '#ffd34d', terrainAt);

  // Объекты по глубине (y): постройки, боссы, монстры, слаймы.
  type Obj = { y: number; draw: () => void };
  const objs: Obj[] = [];
  const perCell = new Map<string, number>();
  const slot = (q: number, r: number) => { const k = key(q, r); const n = perCell.get(k) ?? 0; perCell.set(k, n + 1); return n; };
  for (const b of chunk.buildings) {
    const p = toWorld(b.q, b.r);
    if (!onScreen(p.x, p.y)) continue;
    const n = slot(b.q, b.r);
    const x = p.x + (n ? (n % 2 ? 1 : -1) * S * 0.5 : 0);
    const base = p.y + (n ? S * SQ * 0.15 : 0); // глубина — по клетке, без подъёма на холм
    const y = base - lift(b.q, b.r, x - p.x, base - p.y);
    const w = n ? SIZE.building * 0.55 : SIZE.building;
    objs.push({ y: base, draw: () => {
      sprite(ctx, img(b.asset.asset, 256) ?? (b.asset.fallback ? img(b.asset.fallback, 256) : null), x, y, w, b.own ? '#e0574a' : '#9a7a5a');
      if (b.asset.overlay) sprite(ctx, img(b.asset.overlay, 256), x, y, w, 'transparent');
      if (b.relation && b.relation !== 'own') flag(ctx, x + w * 0.36, y - w * 0.1, w * 0.45, RELATION_COLOR[b.relation]);
      if (b.attention?.length) bubble(ctx, x, y - w * 0.95, b.attention, img);
    } });
  }
  for (const boss of chunk.bosses) {
    const p = toWorld(boss.q, boss.r);
    if (!onScreen(p.x, p.y)) continue;
    const x = p.x + S * 0.35;
    const base = p.y - S * SQ * 0.2;
    const y = base - lift(boss.q, boss.r, x - p.x, base - p.y);
    objs.push({ y: base, draw: () => {
      sprite(ctx, img(`monsters/${boss.key}`, 256), x, y, SIZE.boss, '#7b3fa0');
      hpBar(ctx, x, y - SIZE.boss * 1.0, 70, boss.hpMax ? boss.hp / boss.hpMax : 0);
    } });
  }
  for (const c of cells) {
    if (st.beasts || !st.detail || !c.seen || !c.monsters?.length) continue;
    const p = toWorld(c.q, c.r);
    if (!onScreen(p.x, p.y)) continue;
    const m = c.monsters[(Math.abs(c.q * 7 + c.r * 13)) % c.monsters.length];
    const x = p.x - S * 0.45;
    const base = p.y + S * SQ * 0.25;
    const y = base - lift(c.q, c.r, x - p.x, base - p.y);
    objs.push({ y: base, draw: () => sprite(ctx, img(`monsters/${m}`, 128), x, y, SIZE.monster, '#c8463a') });
  }
  const slimesAt = new Map<string, number>();
  for (const s of chunk.slimes) {
    const p = toWorld(s.q, s.r);
    if (!onScreen(p.x, p.y)) continue;
    const k = key(s.q, s.r);
    const n = slimesAt.get(k) ?? 0;
    slimesAt.set(k, n + 1);
    if (n > 5) continue;
    const selected = s.id === st.selectedId;
    const x = p.x + (1 - (n % 3)) * S * 0.3 + S * 0.1; // справа налево: слева стоит зверь клетки
    const base = p.y + S * SQ * (0.1 + Math.floor(n / 3) * 0.3);
    const y = base - lift(s.q, s.r, x - p.x, base - p.y);
    const w = selected ? SIZE.self : s.own ? SIZE.slime : SIZE.other;
    const asset = slimeSprite(s);
    objs.push({ y: base + 0.1, draw: () => {
      if (selected) {
        ctx.beginPath(); ctx.ellipse(x, y, w * 0.55, w * 0.55 * SQ, 0, 0, Math.PI * 2);
        ctx.strokeStyle = '#2fc79a'; ctx.lineWidth = 3; ctx.stroke();
      }
      sprite(ctx, img(asset, 128), x, y, w, RELATION_COLOR[s.relation]);
      if (s.outlaw) sprite(ctx, img('slimes/_outlaw', 64), x + w * 0.35, y - w * 0.6, w * 0.45, 'transparent');
      if (s.attention?.length) bubble(ctx, x, y - w * 1.15, s.attention, img);
    } });
  }
  objs.sort((a, b) => a.y - b.y).forEach((o) => o.draw());

  // Цель пути выбранного слайма, наведение и выбранная клетка.
  const ring = (c: { q: number; r: number } | null, color: string, width: number) => {
    if (!c) return;
    const p = toWorld(c.q, c.r);
    ctx.beginPath();
    corners.forEach((v, i) => (i ? ctx.lineTo(p.x + v.x, p.y + v.y) : ctx.moveTo(p.x + v.x, p.y + v.y)));
    ctx.closePath();
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke();
  };
  if (st.target) { const p = toWorld(st.target.q, st.target.r); ctx.font = '34px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('🚩', p.x, p.y - lift(st.target.q, st.target.r)); }
  ring(st.hover, 'rgba(255,255,255,0.65)', 3);
  ring(st.picked, '#ffd34d', 4);
}

/** Клетка под экранной точкой — есть ли она в куске. */
export function cellAt(chunk: WorldChunk | null, q: number, r: number): WorldCell | null {
  return chunk?.cells.find((c) => c.q === q && c.r === r) ?? null;
}

export { worldToScreen };
