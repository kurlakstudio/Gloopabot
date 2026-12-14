// Погода и вода живой карты (docs/tech/web-client.md §3.5, этап 2): что рисовать при какой погоде
// и сезоне (GDD §3.11), водные клетки, путь молнии, падение частиц. Чистая логика без Pixi — vitest.
// Погода — только та, что есть в игре (clear, rain, storm, fog, heat, frost); снега в игре нет.

import type { Pt } from './motion';

export type WeatherKind = 'clear' | 'rain' | 'storm' | 'fog' | 'heat' | 'frost';
export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

export interface StreakPlan { count: number; speed: number; len: number; alpha: number; width: number; slant: number }
export interface WeatherPlan {
  /** Струи дождя (px сцены, px/с). */
  streaks: StreakPlan | null;
  /** Вода: сила ряби (alpha волн), скорость волн, блики в секунду на сцену, круги от капель в секунду на клетку. */
  water: { waves: number; flow: number; glints: number; rings: number };
  /** Тучи над листом (штук) и молния: пауза между вспышками, мс. */
  clouds: number;
  lightning: [number, number] | null;
  /** Туман: клочья и дымка к краям (0..1). */
  fog: { banks: number; veil: number } | null;
  /** Лучи солнца (тёплые летом). */
  rays: { warm: boolean } | null;
  /** Летящее в ясный день: лепестки весной, пыльца летом, листья осенью. */
  drift: { kind: 'petal' | 'pollen' | 'leaf'; count: number } | null;
  /** Марево жары: свечение в углу и дрожь воздуха. */
  heat: boolean;
  /** Иней: искры в углах. */
  frost: { sparkles: number } | null;
}

const CALM = { waves: 0.2, flow: 14, glints: 5, rings: 0 };

export function weatherPlan(kind: string, season: string): WeatherPlan {
  const base: WeatherPlan = { streaks: null, water: { ...CALM, glints: 2 }, clouds: 0, lightning: null, fog: null, rays: null, drift: null, heat: false, frost: null };
  switch (kind) {
    case 'clear': {
      const drift = season === 'spring' ? 'petal' : season === 'summer' ? 'pollen' : season === 'autumn' ? 'leaf' : null;
      return { ...base, water: { ...CALM }, rays: { warm: season === 'summer' }, drift: drift ? { kind: drift, count: drift === 'pollen' ? 28 : 18 } : null };
    }
    case 'rain':
      return { ...base, streaks: { count: 260, speed: 820, len: 26, alpha: 0.32, width: 1.2, slant: 0.28 }, water: { waves: 0.16, flow: 18, glints: 0, rings: 0.6 } };
    case 'storm':
      return {
        ...base, streaks: { count: 520, speed: 1150, len: 32, alpha: 0.38, width: 1.4, slant: 0.36 },
        water: { waves: 0.3, flow: 34, glints: 0, rings: 1 }, clouds: 5, lightning: [3500, 9000]
      };
    case 'fog':
      return { ...base, water: { waves: 0.1, flow: 8, glints: 0.5, rings: 0 }, fog: { banks: 9, veil: 0.7 } };
    case 'heat':
      return { ...base, water: { waves: 0.24, flow: 10, glints: 9, rings: 0 }, heat: true, rays: { warm: true } };
    case 'frost':
      return { ...base, water: { waves: 0.12, flow: 6, glints: 4, rings: 0 }, frost: { sparkles: 26 } };
    default:
      return base;
  }
}

/** Генератор случайных чисел с seed (mulberry32): одна погода — одна раскладка частиц. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WATER = new Set(['river', 'sea']);

/** Водные клетки сцены: река и море, а в разлив — затопленная пойма (и на острове, и в фоне). */
export function waterCells<T extends { terrain: string; flooded?: boolean }>(tiles: T[]): T[] {
  return tiles.filter((t) => WATER.has(t.terrain) || Boolean(t.flooded));
}

/**
 * Струя дождя за dt мс: вниз со скоростью speed и вбок по slant; вышла за низ листа — снова сверху
 * со случайным x (rand). Меняет и возвращает частицу.
 */
export function fall<P extends Pt & { v: number; len: number }>(p: P, dtMs: number, plan: StreakPlan, W: number, H: number, rand: () => number): P {
  const d = (p.v * dtMs) / 1000;
  p.y += d;
  p.x -= d * plan.slant;
  if (p.y - p.len > H) {
    p.y -= H + p.len * 2 + rand() * 40;
    p.x = rand() * (W + 300) - 50;
  }
  if (p.x < -60) p.x += W + 120;
  return p;
}

/**
 * Молния сбоку от острова (как у рендерера — не через клетку слайма): ломаная сверху вниз,
 * x — у левого или правого края листа.
 */
export function boltPath(rand: () => number, W: number, yFrom: number, yTo: number, steps = 9): Pt[] {
  let x = W * (rand() < 0.5 ? 0.06 + rand() * 0.12 : 0.82 + rand() * 0.12);
  const pts: Pt[] = [{ x, y: yFrom }];
  for (let i = 1; i <= steps; i++) {
    x += (rand() - 0.5) * 60;
    pts.push({ x, y: yFrom + ((yTo - yFrom) * i) / steps });
  }
  return pts;
}

/** Яркость вспышки молнии через t мс после удара: резкий пик, повтор-мерцание, затухание (0..1). */
export function flashAt(t: number): number {
  if (t < 0 || t > 600) return 0;
  if (t < 60) return t / 60;
  if (t < 140) return 1 - ((t - 60) / 80) * 0.7;
  if (t < 190) return 0.3 + ((t - 140) / 50) * 0.5;
  return 0.8 * (1 - (t - 190) / 410);
}
