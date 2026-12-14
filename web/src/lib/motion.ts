// Живая карта (docs/tech/web-client.md §3.5): чистая математика анимации — где слайм между клетками,
// прыжок, дыхание, пунктир пути, сдвиг между сценами. Без Pixi и DOM — проверяется vitest.

export interface Pt { x: number; y: number }
export interface QR { q: number; r: number }
/** Шаг из read-модели (mapView.motionOf) во времени клиента, мс. */
export interface StepTiming { startsMs: number; arrivesMs: number }

/** Прыжок: период, доля полёта, высота (px сцены), сила сжатия при приземлении. */
export const HOP = { periodMs: 900, airShare: 0.55, height: 14, squash: 0.14 } as const;
/** Дыхание фигуры на месте: сила и частота (рад/с). */
export const BREATH = { slime: { amp: 0.035, speed: 2.2 }, monster: { amp: 0.018, speed: 1.4 } } as const;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const easeInOut = (s: number) => (s < 0.5 ? 2 * s * s : 1 - ((-2 * s + 2) ** 2) / 2);

/** Поправка к часам клиента: серверное «сейчас» минус момент получения ответа. */
export function clockOffset(serverNow: string, receivedAt: number): number {
  const t = Date.parse(serverNow);
  return Number.isFinite(t) && receivedAt > 0 ? t - receivedAt : 0;
}

/** Шаг в мс клиента; null — шага нет или время битое. */
export function stepTiming(m: { startsAt: string; arrivesAt: string } | null | undefined): StepTiming | null {
  if (!m) return null;
  const startsMs = Date.parse(m.startsAt);
  const arrivesMs = Date.parse(m.arrivesAt);
  return Number.isFinite(startsMs) && Number.isFinite(arrivesMs) && arrivesMs > startsMs ? { startsMs, arrivesMs } : null;
}

export interface HopPose {
  /** Доля пути от клетки до клетки, 0..1. */
  along: number;
  /** Высота над землёй, px сцены. */
  lift: number;
  /** Растяжение по горизонтали и вертикали (1 — как есть). */
  sx: number; sy: number;
  /** Сколько раз слайм приземлился на этом шаге: выросло — момент приземления (пыль). */
  hop: number;
}

/**
 * Поза слайма на шаге в момент t (время сервера): путь из клетки в клетку — чередой прыжков по
 * HOP.periodMs; вперёд он продвигается только в полёте, на земле — сжимается и распрямляется.
 * reduced (prefers-reduced-motion) — ровное скольжение без прыжков.
 */
export function hopPose(step: StepTiming, t: number, reduced = false): HopPose {
  const duration = step.arrivesMs - step.startsMs;
  const p = clamp01((t - step.startsMs) / duration);
  const n = Math.max(1, Math.round(duration / HOP.periodMs));
  if (reduced) return { along: p, lift: 0, sx: 1, sy: 1, hop: 0 };
  if (p >= 1) return { along: 1, lift: 0, sx: 1, sy: 1, hop: n };
  const k = Math.min(n - 1, Math.floor(p * n));
  const u = p * n - k;
  if (u < HOP.airShare) {
    const s = u / HOP.airShare;
    const arc = Math.sin(Math.PI * s);
    return { along: (k + easeInOut(s)) / n, lift: arc * HOP.height, sx: 1 - 0.06 * arc, sy: 1 + 0.1 * arc, hop: k };
  }
  const g = (u - HOP.airShare) / (1 - HOP.airShare);
  const squash = HOP.squash * (1 - g) ** 2;
  return { along: (k + 1) / n, lift: 0, sx: 1 + squash * 0.8, sy: 1 - squash, hop: k + 1 };
}

/** Дыхание на месте: растяжение фигуры в момент t (мс), phase — сдвиг, чтобы фигурки дышали вразнобой. */
export function breath(kind: 'slime' | 'monster', t: number, phase = 0): { sx: number; sy: number } {
  const b = BREATH[kind];
  const s = Math.sin((t / 1000) * b.speed + phase);
  return { sx: 1 - b.amp * 0.7 * s, sy: 1 + b.amp * s };
}

export const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
export const lerpPt = (a: Pt, b: Pt, k: number): Pt => ({ x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) });

/** Плавное догоняние цели за dt мс со скоростью rate (1/с): кадр не зависит от частоты кадров. */
export function follow(cur: Pt, target: Pt, dtMs: number, rate: number): Pt {
  return lerpPt(cur, target, 1 - Math.exp(-(dtMs / 1000) * rate));
}

/**
 * Куда слайм идёт на картинке: точка в клетке to с тем же сдвигом от центра клетки, что у фигурки
 * в клетке from (сцена ставит её в слот — не всегда в центр). null — клетки нет на сцене.
 */
export function stepTarget(tiles: (QR & Pt)[], rest: Pt, from: QR, to: QR): Pt | null {
  const a = tiles.find((t) => t.q === from.q && t.r === from.r);
  const b = tiles.find((t) => t.q === to.q && t.r === to.r);
  if (!a || !b) return null;
  return { x: b.x + (rest.x - a.x), y: b.y + (rest.y - a.y) };
}

/**
 * Сдвиг между сценами, когда центр сменился: где клетка нового центра стояла на старой картинке
 * минус где она на новой. Новую сцену кладут со сдвигом и ведут к нулю — карта едет, а не прыгает.
 * null — новой клетки на старой сцене нет (телепорт, другой слайм): без проезда.
 */
export function sceneShift(oldTiles: (QR & Pt)[], newTiles: (QR & Pt)[], center: QR): Pt | null {
  const a = oldTiles.find((t) => t.q === center.q && t.r === center.r);
  const b = newTiles.find((t) => t.q === center.q && t.r === center.r);
  if (!a || !b) return null;
  const d = { x: a.x - b.x, y: a.y - b.y };
  return d.x === 0 && d.y === 0 ? null : d;
}

/**
 * Пунктир по ломаной: отрезки-штрихи длиной dash с промежутком gap; offset сдвигает рисунок вдоль
 * линии (бегущий пунктир). Возвращает пары точек.
 */
export function dashSegments(points: Pt[], dash: number, gap: number, offset = 0): [Pt, Pt][] {
  const out: [Pt, Pt][] = [];
  const period = dash + gap;
  if (points.length < 2 || dash <= 0 || period <= 0) return out;
  let pos = -(((offset % period) + period) % period);   // начало текущего штриха вдоль линии
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len === 0) continue;
    const segEnd = walked + len;
    while (pos < segEnd) {
      const s = Math.max(pos, walked);
      const e = Math.min(pos + dash, segEnd);
      if (e > s) out.push([lerpPt(a, b, (s - walked) / len), lerpPt(a, b, (e - walked) / len)]);
      if (pos + dash <= segEnd) pos += period;
      else break;
    }
    walked = segEnd;
  }
  return out;
}

/**
 * Глубина движущейся фигурки среди неподвижных объектов (они — в порядке рисования рендерера):
 * сразу после последнего объекта, чья точка опоры выше (меньше y). Возвращает дробный zIndex.
 */
export function depthAmong(ys: number[], y: number): number {
  let z = -1;
  for (let i = 0; i < ys.length; i++) if (ys[i] <= y) z = i;
  return z + 0.5;
}

/**
 * Айдл монстра и босса: дыхание, покачивание вокруг ног и время от времени «вздрог» — у зверя
 * подскок, у босса — грозное раздувание; aura — пульс свечения под боссом (0..1). Период вздрога
 * и фаза — от seed: звери на карте живут вразнобой.
 */
export const MONSTER_IDLE = {
  monster: { amp: 0.04, speed: 1.7, sway: 0.045, swaySpeed: 0.9, every: [3500, 7000], twitchMs: 420, lift: 6, puff: 0, auraSpeed: 0 },
  boss: { amp: 0.028, speed: 1.0, sway: 0.018, swaySpeed: 0.5, every: [6000, 10000], twitchMs: 800, lift: 0, puff: 0.07, auraSpeed: 1.6 }
} as const;

export interface IdlePose { sx: number; sy: number; rot: number; lift: number; aura: number }

const frac = (v: number) => v - Math.floor(v);

export function monsterIdle(kind: 'monster' | 'boss', t: number, seed: number): IdlePose {
  const c = MONSTER_IDLE[kind];
  const sec = t / 1000;
  const phase = frac(seed * 0.6180339887) * Math.PI * 2;
  const b = Math.sin(sec * c.speed + phase);
  let sx = 1 - c.amp * 0.7 * b;
  let sy = 1 + c.amp * b;
  const rot = c.sway * Math.sin(sec * c.swaySpeed + phase * 1.3);
  const period = c.every[0] + (c.every[1] - c.every[0]) * frac(seed * 0.7548776662);
  const local = (((t + frac(seed * 0.5698402910) * period) % period) + period) % period;
  let lift = 0;
  if (local < c.twitchMs) {
    const s = local / c.twitchMs;
    const arc = Math.sin(Math.PI * s);
    lift = c.lift * arc;
    sy *= 1 + 0.1 * arc * (c.lift ? 1 : 0) + c.puff * arc;
    sx *= 1 - 0.05 * arc * (c.lift ? 1 : 0) + c.puff * arc;
  }
  const aura = c.auraSpeed ? 0.5 + 0.5 * Math.sin(sec * c.auraSpeed + phase) : 0;
  return { sx, sy, rot, lift, aura };
}
