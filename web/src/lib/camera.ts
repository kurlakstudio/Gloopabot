// Камера живой карты (docs/tech/web-client.md §3.5, этап 3): окно VIEW (размер листа бота) на широкую
// сцену. Камера — точка сцены в середине окна и масштаб; окно не выходит за сцену. Чистая математика —
// Pixi (world) и SVG-гексы (viewBox) берут из неё одно и то же окно.

import type { Pt } from './motion';

export interface Size { w: number; h: number }
export interface Camera { x: number; y: number; zoom: number }
export interface Rect { x: number; y: number; w: number; h: number }

/** Окно камеры в логических px: как лист бота — при масштабе 1 карта выглядит как раньше. */
export const VIEW: Size = { w: 900, h: 860 };
/** Насколько можно приблизить. */
export const MAX_ZOOM = 2.2;
/** Свой слайм — ниже середины окна, как на картинке бота (центр листа 430, слайм — 500). */
export const SELF_OFFSET_Y = 70;
/** Шаг кнопок «+» и «−». */
export const ZOOM_STEP = 1.35;

/** Самый мелкий масштаб, при котором окно ещё целиком в сцене (без пустых полей). */
export function fitZoom(scene: Size, view: Size = VIEW): number {
  return Math.max(view.w / scene.w, view.h / scene.h);
}

/** Окно камеры в координатах сцены. */
export function rectOf(cam: Camera, view: Size = VIEW): Rect {
  const w = view.w / cam.zoom;
  const h = view.h / cam.zoom;
  return { x: cam.x - w / 2, y: cam.y - h / 2, w, h };
}

/** Масштаб — в пределах [fitZoom, MAX_ZOOM], окно — внутри сцены. */
export function clampCamera(cam: Camera, scene: Size, view: Size = VIEW): Camera {
  const zoom = Math.min(MAX_ZOOM, Math.max(fitZoom(scene, view), cam.zoom));
  const w = view.w / zoom;
  const h = view.h / zoom;
  const clampAxis = (c: number, half: number, size: number) => (half * 2 >= size ? size / 2 : Math.min(size - half, Math.max(half, c)));
  return { x: clampAxis(cam.x, w / 2, scene.w), y: clampAxis(cam.y, h / 2, scene.h), zoom };
}

/** Точка окна (логические px от левого верхнего угла) → точка сцены. */
export function viewToScene(cam: Camera, p: Pt, view: Size = VIEW): Pt {
  const r = rectOf(cam, view);
  return { x: r.x + p.x / cam.zoom, y: r.y + p.y / cam.zoom };
}

/** Точка сцены → точка окна (для подсказки поверх карты). */
export function sceneToView(cam: Camera, p: Pt, view: Size = VIEW): Pt {
  const r = rectOf(cam, view);
  return { x: (p.x - r.x) * cam.zoom, y: (p.y - r.y) * cam.zoom };
}

/** Сдвинуть окно на (dx, dy) логических px окна (перетаскивание: карта едет за пальцем). */
export function panBy(cam: Camera, dx: number, dy: number): Camera {
  return { ...cam, x: cam.x - dx / cam.zoom, y: cam.y - dy / cam.zoom };
}

/** Масштаб в factor раз вокруг точки окна anchor: точка сцены под курсором остаётся под ним. */
export function zoomAt(cam: Camera, factor: number, anchor: Pt, view: Size = VIEW): Camera {
  const before = viewToScene(cam, anchor, view);
  const zoom = cam.zoom * factor;
  const next = { ...cam, zoom };
  const after = viewToScene(next, anchor, view);
  return { x: cam.x + (before.x - after.x), y: cam.y + (before.y - after.y), zoom };
}

/** Куда смотреть, следуя за своим слаймом (ноги в pt). */
export function followTarget(self: Pt, zoom: number): Camera {
  return { x: self.x, y: self.y - SELF_OFFSET_Y, zoom };
}

/** Плавно к цели за dt мс (rate — 1/с), и масштаб тоже. */
export function approach(cam: Camera, target: Camera, dtMs: number, rate: number): Camera {
  const k = 1 - Math.exp(-(dtMs / 1000) * rate);
  return { x: cam.x + (target.x - cam.x) * k, y: cam.y + (target.y - cam.y) * k, zoom: cam.zoom + (target.zoom - cam.zoom) * k };
}

/** viewBox SVG для окна камеры. */
export function viewBoxOf(cam: Camera, view: Size = VIEW): string {
  const r = rectOf(cam, view);
  return `${r.x.toFixed(2)} ${r.y.toFixed(2)} ${r.w.toFixed(2)} ${r.h.toFixed(2)}`;
}

/**
 * Камера, общая для MapCanvas (ввод: перетаскивание, колесо, щипок, кнопки) и MapStage (кадр Pixi):
 * cam — где она сейчас; follow — ведёт за своим слаймом с масштабом zoom; target — куда плавно
 * доехать после кнопки (не следуя). Изменяется на месте — без перерисовки React на каждый кадр.
 */
export interface CameraRig { cam: Camera; follow: boolean; zoom: number; target: Camera | null }

export function newRig(self: Pt | null, scene: Size, view: Size = VIEW): CameraRig {
  const start = self ? followTarget(self, 1) : { x: scene.w / 2, y: scene.h / 2, zoom: 1 };
  return { cam: clampCamera(start, scene, view), follow: true, zoom: 1, target: null };
}

/**
 * Шаг камеры за кадр: следом за слаймом (если follow и он есть), к цели кнопки, иначе — стоит; всегда
 * в пределах сцены. reduced — без плавности.
 */
export function stepRig(rig: CameraRig, self: Pt | null, scene: Size, dtMs: number, reduced: boolean, view: Size = VIEW): Camera {
  let goal: Camera | null = null;
  if (rig.follow && self) goal = followTarget(self, rig.zoom);
  else if (rig.target) goal = rig.target;
  if (goal) {
    const clamped = clampCamera(goal, scene, view);
    rig.cam = reduced ? clamped : approach(rig.cam, clamped, dtMs, rig.follow ? 5 : 10);
    if (rig.target && !rig.follow && Math.abs(rig.cam.zoom - clamped.zoom) < 1e-3 && Math.hypot(rig.cam.x - clamped.x, rig.cam.y - clamped.y) < 0.5) rig.target = null;
  }
  rig.cam = clampCamera(rig.cam, scene, view);
  return rig.cam;
}
