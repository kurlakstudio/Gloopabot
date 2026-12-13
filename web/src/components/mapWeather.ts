import type { Container, Graphics, Sprite, Texture, TilingSprite } from 'pixi.js';
import type { MapScene, MapWeather } from '../lib/api';
import { hexPoints } from '../lib/hexmap';
import { boltPath, fall, flashAt, seeded, waterCells, weatherPlan, type WeatherPlan } from '../lib/weather';

// Погода и вода живой карты (docs/tech/web-client.md §3.5, этап 2) на PixiJS. Вода — под объектами:
// бегущая рябь (две тайловые текстуры волн навстречу друг другу), блики, круги от капель — всё
// внутри маски водных гексов. Небо — над объектами, под слоем подписей: струи дождя, тучи и молния,
// туман, лучи солнца, лепестки, пыльца и листья, марево жары, иней. Текстуры рисуются кодом один
// раз на вкладку; тучи и туман — картинки из docs/art (/api/map/assets).

type Pixi = typeof import('pixi.js');

export interface WeatherLayer {
  /** Вода: класть над землёй, под тенями и объектами. */
  water: Container;
  /** Небо: в координатах окна камеры, поверх карты (под плашкой и кнопками сайта). */
  sky: Container;
  update(dtMs: number, now: number): void;
  destroy(): void;
}

// ── Текстуры кодом ──────────────────────────────────────────────────────────
const generated = new Map<string, Texture>();

function canvasTexture(PIXI: Pixi, key: string, w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): Texture {
  const hit = generated.get(key);
  if (hit) return hit;
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  draw(cv.getContext('2d')!);
  const tex = PIXI.Texture.from(cv);
  generated.set(key, tex);
  return tex;
}

/** Волны: светлые прерывистые извилистые штрихи, бесшовно по обеим осям (период 256). */
function waveTexture(PIXI: Pixi): Texture {
  const tex = canvasTexture(PIXI, 'waves', 256, 256, (c) => {
    const rand = seeded(7);
    c.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    c.lineCap = 'round';
    for (let i = 0; i < 16; i++) {
      const y0 = (i * 256) / 16 + rand() * 8;
      const k = 1 + Math.floor(rand() * 3);
      const phase = rand() * Math.PI * 2;
      const dash = 10 + rand() * 22;
      c.lineWidth = 1 + rand() * 1.4;
      c.setLineDash([dash, 64 - dash]);
      c.lineDashOffset = rand() * 64;
      for (const dy of [-256, 0, 256]) {
        c.beginPath();
        for (let x = 0; x <= 256; x += 4) {
          const y = y0 + dy + 3 * Math.sin((x / 256) * Math.PI * 2 * k + phase);
          if (x === 0) c.moveTo(x, y); else c.lineTo(x, y);
        }
        c.stroke();
      }
    }
  });
  tex.source.addressMode = 'repeat';
  return tex;
}

const softDot = (PIXI: Pixi) => canvasTexture(PIXI, 'dot', 32, 32, (c) => {
  const g = c.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.4, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, 32, 32);
});

const streakTexture = (PIXI: Pixi) => canvasTexture(PIXI, 'streak', 4, 64, (c) => {
  const g = c.createLinearGradient(0, 0, 0, 64);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(1, 'rgba(255,255,255,1)');
  c.fillStyle = g;
  c.fillRect(1, 0, 2, 64);
});

const ringTexture = (PIXI: Pixi) => canvasTexture(PIXI, 'ring', 64, 30, (c) => {
  c.strokeStyle = 'rgba(255,255,255,1)';
  c.lineWidth = 2;
  c.beginPath();
  c.ellipse(32, 15, 30, 13, 0, 0, Math.PI * 2);
  c.stroke();
});

/** Луч: клин от вершины слева, гаснет к концу. */
const rayTexture = (PIXI: Pixi) => canvasTexture(PIXI, 'ray', 512, 64, (c) => {
  const g = c.createLinearGradient(0, 0, 512, 0);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.beginPath();
  c.moveTo(0, 32);
  c.lineTo(512, 0);
  c.lineTo(512, 64);
  c.closePath();
  c.fill();
});

const glowTexture = (PIXI: Pixi) => canvasTexture(PIXI, 'glow', 256, 256, (c) => {
  const g = c.createRadialGradient(128, 128, 4, 128, 128, 128);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, 256, 256);
});

/** Дымка тумана: прозрачная середина, гуще к краям (как у рендерера). */
const veilTexture = (PIXI: Pixi, W: number, H: number, cy: number) => canvasTexture(PIXI, `veil:${W}x${H}:${cy}`, W / 4, H / 4, (c) => {
  const g = c.createRadialGradient(W / 8, cy / 4, 40, W / 8, cy / 4, (Math.max(W, H) * 0.62) / 4);
  g.addColorStop(0, 'rgba(238,238,232,0)');
  g.addColorStop(1, 'rgba(238,238,232,0.78)');
  c.fillStyle = 'rgba(236,236,230,0.16)';
  c.fillRect(0, 0, W / 4, H / 4);
  c.fillStyle = g;
  c.fillRect(0, 0, W / 4, H / 4);
});

const starTexture = (PIXI: Pixi) => canvasTexture(PIXI, 'star', 24, 24, (c) => {
  c.strokeStyle = 'rgba(255,255,255,1)';
  c.lineWidth = 1.4;
  c.lineCap = 'round';
  for (let k = 0; k < 3; k++) {
    const b = (k * Math.PI) / 3;
    c.beginPath();
    c.moveTo(12 - Math.cos(b) * 9, 12 - Math.sin(b) * 9);
    c.lineTo(12 + Math.cos(b) * 9, 12 + Math.sin(b) * 9);
    c.stroke();
  }
});

const petalTexture = (PIXI: Pixi) => canvasTexture(PIXI, 'petal', 14, 10, (c) => {
  c.fillStyle = '#f7b8c8';
  c.beginPath();
  c.ellipse(7, 5, 6, 3.6, 0, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = 'rgba(255,255,255,0.6)';
  c.beginPath();
  c.ellipse(5.5, 4, 2.2, 1.2, 0, 0, Math.PI * 2);
  c.fill();
});

const leafTexture = (PIXI: Pixi) => canvasTexture(PIXI, 'leaf', 16, 10, (c) => {
  c.fillStyle = '#d9822b';
  c.beginPath();
  c.moveTo(1, 5);
  c.quadraticCurveTo(8, -2, 15, 5);
  c.quadraticCurveTo(8, 12, 1, 5);
  c.fill();
  c.strokeStyle = 'rgba(110,60,20,0.7)';
  c.lineWidth = 0.8;
  c.beginPath();
  c.moveTo(1, 5);
  c.lineTo(15, 5);
  c.stroke();
});

const images = new Map<string, Promise<Texture | null>>();
function imageTexture(PIXI: Pixi, url: string): Promise<Texture | null> {
  let p = images.get(url);
  if (!p) {
    const img = new Image();
    img.src = url;
    p = img.decode().then(() => PIXI.Texture.from(img), () => { images.delete(url); return null; });
    images.set(url, p);
  }
  return p;
}

/** Загрузить картинки погоды заранее (тучи, туман): новую сцену меняют, когда всё готово. */
export async function preloadWeather(PIXI: Pixi, w: MapWeather | null | undefined): Promise<void> {
  if (!w) return;
  const plan = weatherPlan(w.kind, w.season);
  await Promise.all([plan.clouds ? imageTexture(PIXI, w.images.cloud) : null, plan.fog ? imageTexture(PIXI, w.images.fog) : null]);
}

// ── Слой погоды ─────────────────────────────────────────────────────────────

interface Life { s: Sprite; age: number; life: number; peak: number }

/**
 * Собрать погоду и воду сцены (не прикрепляя к сцене Pixi — это делает MapStage одним кадром).
 * reduced — без движения: всё стоит, без молний.
 */
export async function createWeather(PIXI: Pixi, scene: MapScene, view: { w: number; h: number }, reduced: boolean): Promise<WeatherLayer> {
  // Вода — в координатах сцены (едет и масштабируется с камерой), небо — в координатах окна камеры:
  // дождь, туман, лучи и иней не приближаются вместе с картой.
  const SW = scene.width;
  const SH = scene.height;
  const W = view.w;
  const H = view.h;
  const skyCenterY = Math.round(H / 2 + 70);   // свой слайм в окне — ниже середины (camera.SELF_OFFSET_Y)
  const w = scene.weather ?? null;
  const plan: WeatherPlan = weatherPlan(w?.kind ?? 'clear', w?.season ?? 'summer');
  const rand = seeded(w?.seed ?? 1);
  const [cloudTex, fogTex] = await Promise.all([
    w && plan.clouds ? imageTexture(PIXI, w.images.cloud) : null,
    w && plan.fog ? imageTexture(PIXI, w.images.fog) : null
  ]);
  const updates: ((dt: number, now: number) => void)[] = [];

  // Вода.
  const water = new PIXI.Container();
  const cells = waterCells([...scene.tiles, ...scene.context]);
  if (cells.length) {
    const { size, squash } = scene.hex;
    const mask = new PIXI.Graphics();
    for (const c of cells) mask.poly(hexPoints(c.x, c.y, size * 1.02, squash).flat()).fill(0xffffff);
    water.addChild(mask);
    const inner = new PIXI.Container();
    inner.mask = mask;
    water.addChild(inner);
    const waves = waveTexture(PIXI);
    const layers: { t: TilingSprite; dir: number; k: number }[] = [];
    for (const [scale, dir, k, alpha] of [[1, 1, 1, 1], [1.35, -1, 0.7, 0.7]] as const) {
      const t = new PIXI.TilingSprite({ texture: waves, width: SW, height: SH });
      t.tileScale.set(scale, scale * squash);
      t.blendMode = 'add';
      t.tint = 0xcfe8ff;
      t.alpha = plan.water.waves * alpha;
      t.tilePosition.set(rand() * 256, rand() * 256);
      inner.addChild(t);
      layers.push({ t, dir, k });
    }
    updates.push((dt) => {
      for (const { t, dir, k } of layers) {
        t.tilePosition.x += (dir * plan.water.flow * k * dt) / 1000;
        t.tilePosition.y += (plan.water.flow * 0.15 * k * dt) / 1000;
      }
    });
    // Блики и круги от капель — короткоживущие спрайты внутри маски.
    const lives: Life[] = [];
    const spot = () => {
      const c = cells[Math.floor(rand() * cells.length)];
      return { x: c.x + (rand() - 0.5) * size * 1.1, y: c.y + (rand() - 0.5) * size * squash * 0.9 };
    };
    const spawn = (tex: Texture, kind: 'glint' | 'ring') => {
      const s = new PIXI.Sprite(tex);
      s.anchor.set(0.5);
      const p = spot();
      s.position.set(p.x, p.y);
      s.blendMode = 'add';
      s.alpha = 0;
      if (kind === 'glint') s.scale.set(0.35 + rand() * 0.3, 0.08 + rand() * 0.05);
      else s.scale.set(0.1);
      inner.addChild(s);
      lives.push({ s, age: 0, life: kind === 'glint' ? 600 + rand() * 600 : 700 + rand() * 300, peak: kind === 'glint' ? 0.9 : 0.55 });
    };
    const dot = softDot(PIXI);
    const ring = ringTexture(PIXI);
    let glintDebt = 0;
    let ringDebt = 0;
    updates.push((dt) => {
      glintDebt += (plan.water.glints * dt) / 1000;
      ringDebt += (plan.water.rings * cells.length * dt) / 1000;
      for (; glintDebt >= 1; glintDebt--) spawn(dot, 'glint');
      for (; ringDebt >= 1; ringDebt--) spawn(ring, 'ring');
      for (let i = lives.length - 1; i >= 0; i--) {
        const l = lives[i];
        l.age += dt;
        const u = l.age / l.life;
        if (u >= 1) { l.s.destroy(); lives.splice(i, 1); continue; }
        if (l.s.texture === ring) {
          l.s.scale.set(0.1 + u * 0.35);
          l.s.alpha = l.peak * (1 - u);
        } else l.s.alpha = l.peak * Math.sin(Math.PI * u);
      }
    });
  }

  // Небо.
  const sky = new PIXI.Container();

  if (plan.rays) {
    const tex = rayTexture(PIXI);
    const color = plan.rays.warm ? 0xffe296 : 0xfff6d2;
    const rays: { s: Sprite; base: number; phase: number }[] = [];
    for (let i = 0; i < 5; i++) {
      const s = new PIXI.Sprite(tex);
      s.anchor.set(0, 0.5);
      s.position.set(-40, -40);
      const len = Math.max(W, H) * 1.2;
      s.scale.set(len / 512, (0.07 + (i % 2) * 0.04) * len / 64);
      s.rotation = (25 + i * 9) * (Math.PI / 180);
      s.blendMode = 'screen';
      s.tint = color;
      s.alpha = 0.22;
      sky.addChild(s);
      rays.push({ s, base: s.rotation, phase: rand() * Math.PI * 2 });
    }
    updates.push((_, now) => {
      for (const r of rays) {
        r.s.alpha = 0.16 + 0.08 * Math.sin(now / 2600 + r.phase);
        r.s.rotation = r.base + 0.012 * Math.sin(now / 4100 + r.phase);
      }
    });
  }

  if (plan.heat) {
    const glare = new PIXI.Sprite(glowTexture(PIXI));
    glare.anchor.set(0.5);
    glare.position.set(W - 90, 90);
    glare.scale.set(1040 / 256);
    glare.tint = 0xfff5cd;
    glare.blendMode = 'screen';
    sky.addChild(glare);
    const warm = new PIXI.Graphics().rect(0, 0, W, H).fill({ color: 0xffaa3c });
    warm.blendMode = 'add';
    warm.alpha = 0.05;
    sky.addChild(warm);
    updates.push((_, now) => {
      glare.alpha = 0.6 + 0.15 * Math.sin(now / 1700);
      warm.alpha = 0.04 + 0.025 * Math.sin(now / 900);
    });
  }

  if (plan.fog && fogTex) {
    const veil = new PIXI.Sprite(veilTexture(PIXI, W, H, skyCenterY));
    veil.width = W;
    veil.height = H;
    veil.alpha = plan.fog.veil / 0.78;
    sky.addChild(veil);
    const banks: { s: Sprite; speed: number; base: number; span: number }[] = [];
    for (let i = 0; i < plan.fog.banks; i++) {
      const s = new PIXI.Sprite(fogTex);
      const bw = 520 + rand() * 380;
      s.width = bw;
      s.height = bw * (0.8 + rand() * 0.5);
      s.alpha = 0.4 + rand() * 0.35;
      s.y = skyCenterY - 380 + i * 75 + (rand() - 0.5) * 40;
      sky.addChild(s);
      banks.push({ s, speed: (6 + rand() * 10) * (i % 2 ? 1 : -1), base: rand() * (W + bw), span: W + bw });
    }
    // Положение — от времени, а не от прошлого кадра: перечитали сцену — клочья на тех же местах.
    updates.push((_, now) => {
      for (const b of banks) {
        const x = (((b.base + (b.speed * now) / 1000) % b.span) + b.span) % b.span;
        b.s.x = x - b.s.width;
      }
    });
  }

  if (plan.clouds && cloudTex) {
    const clouds: { s: Sprite; speed: number; base: number; span: number }[] = [];
    for (let i = 0; i < plan.clouds; i++) {
      const s = new PIXI.Sprite(cloudTex);
      const cw = 190 + rand() * 60;
      s.width = cw;
      s.height = cw * (cloudTex.height / cloudTex.width);
      s.alpha = 0.93;
      s.y = w!.top - cw * 0.6 + (rand() - 0.5) * 20;
      sky.addChild(s);
      clouds.push({ s, speed: 5 + rand() * 6, base: -80 + i * (W / 4) + (rand() - 0.5) * 50 + 400, span: W + 400 });
    }
    updates.push((_, now) => {
      for (const c of clouds) c.s.x = ((((c.base + (c.speed * now) / 1000) % c.span) + c.span) % c.span) - 200;
    });
  }

  if (plan.streaks) {
    const st = plan.streaks;
    const tex = streakTexture(PIXI);
    const drops: { s: Sprite; x: number; y: number; v: number; len: number }[] = [];
    const angle = Math.atan(st.slant);
    for (let i = 0; i < st.count; i++) {
      const s = new PIXI.Sprite(tex);
      s.anchor.set(0.5, 1);
      const len = st.len * (0.7 + rand() * 0.6);
      s.scale.set(st.width / 2, len / 64);
      s.rotation = angle;
      s.tint = 0xd7e4ff;
      s.alpha = st.alpha * (0.6 + rand() * 0.6);
      sky.addChild(s);
      const d = { s, x: rand() * (W + 300) - 50, y: rand() * H, v: st.speed * (0.85 + rand() * 0.3), len };
      s.position.set(d.x, d.y);
      drops.push(d);
    }
    updates.push((dt) => {
      for (const d of drops) {
        fall(d, dt, st, W, H, rand);
        d.s.position.set(d.x, d.y);
      }
    });
  }

  if (plan.drift) {
    const kind = plan.drift.kind;
    const tex = kind === 'petal' ? petalTexture(PIXI) : kind === 'leaf' ? leafTexture(PIXI) : softDot(PIXI);
    const bits: { s: Sprite; x: number; y: number; vy: number; vx: number; phase: number; spin: number }[] = [];
    for (let i = 0; i < plan.drift.count; i++) {
      const s = new PIXI.Sprite(tex);
      s.anchor.set(0.5);
      if (kind === 'pollen') {
        s.scale.set(0.12 + rand() * 0.12);
        s.tint = 0xffe7a0;
        s.blendMode = 'add';
        s.alpha = 0.7;
      } else s.scale.set(0.8 + rand() * 0.5);
      sky.addChild(s);
      bits.push({
        s, x: rand() * W, y: rand() * H, phase: rand() * Math.PI * 2, spin: (rand() - 0.5) * 3,
        vy: kind === 'pollen' ? -4 - rand() * 6 : 18 + rand() * 16, vx: kind === 'pollen' ? (rand() - 0.5) * 8 : 10 + rand() * 12
      });
    }
    updates.push((dt, now) => {
      const k = dt / 1000;
      for (const b of bits) {
        b.y += b.vy * k;
        b.x += (b.vx + Math.sin(now / 900 + b.phase) * (kind === 'pollen' ? 6 : 18)) * k;
        if (b.y > H + 20) { b.y = -20; b.x = rand() * W; }
        if (b.y < -20) { b.y = H + 20; b.x = rand() * W; }
        if (b.x > W + 20) b.x = -20;
        if (b.x < -20) b.x = W + 20;
        b.s.position.set(b.x, b.y);
        if (kind === 'pollen') b.s.alpha = 0.45 + 0.35 * Math.sin(now / 500 + b.phase);
        else {
          b.s.rotation += b.spin * k;
          b.s.scale.y = Math.abs(Math.cos(now / 400 + b.phase)) * 0.9 + 0.2;   // переворачивается в полёте
        }
      }
    });
  }

  if (plan.frost) {
    const glow = glowTexture(PIXI);
    for (const [cx, cy] of [[0, 0], [W, 0], [0, H], [W, H]]) {
      const g = new PIXI.Sprite(glow);
      g.anchor.set(0.5);
      g.position.set(cx, cy);
      g.scale.set(460 / 256);
      g.tint = 0xf5faff;
      g.alpha = 0.75;
      sky.addChild(g);
    }
    const tint = new PIXI.Graphics().rect(0, 0, W, H).fill({ color: 0xaacdf5 });
    tint.blendMode = 'screen';
    tint.alpha = 0.08;
    sky.addChild(tint);
    const star = starTexture(PIXI);
    const stars: { s: Sprite; phase: number; speed: number }[] = [];
    for (let i = 0; i < plan.frost.sparkles; i++) {
      const s = new PIXI.Sprite(star);
      s.anchor.set(0.5);
      const corner = i % 4;
      const r = rand() * 180;
      const a = rand() * Math.PI * 2;
      s.position.set((corner % 2 ? W : 0) + Math.cos(a) * r, (corner < 2 ? 0 : H) + Math.sin(a) * r);
      sky.addChild(s);
      stars.push({ s, phase: rand() * Math.PI * 2, speed: 0.6 + rand() * 1.2 });
    }
    updates.push((_, now) => {
      for (const st of stars) {
        const v = 0.5 + 0.5 * Math.sin((now / 1000) * st.speed + st.phase);
        st.s.alpha = 0.3 + 0.7 * v;
        st.s.scale.set(0.4 + 0.5 * v);
        st.s.rotation = (now / 4000) * st.speed;
      }
    });
  }

  if (plan.lightning && !reduced) {
    const [minGap, maxGap] = plan.lightning;
    const flash = new PIXI.Graphics().rect(0, 0, W, H).fill({ color: 0xffffff });
    flash.blendMode = 'add';
    flash.alpha = 0;
    const bolt: Graphics = new PIXI.Graphics();
    bolt.alpha = 0;
    sky.addChild(flash, bolt);
    let next = 0;
    let struck = -Infinity;
    const top = w?.top ?? 120;
    updates.push((_, now) => {
      if (!next) next = now + minGap * rand();
      if (now >= next) {
        struck = now;
        next = now + minGap + (maxGap - minGap) * rand();
        const pts = boltPath(rand, W, top + 70, top + 200 + rand() * 120).flatMap((p) => [p.x, p.y]);
        bolt.clear();
        bolt.poly(pts, false).stroke({ color: 0xbed7ff, width: 10, alpha: 0.35, join: 'round' });
        bolt.poly(pts, false).stroke({ color: 0xffffff, width: 3, join: 'round' });
      }
      const f = flashAt(now - struck);
      flash.alpha = 0.22 * f;
      bolt.alpha = f;
    });
  }

  // Без движения — один кадр, чтобы всё встало на места, и дальше стоит.
  let primed = false;
  return {
    water, sky,
    update(dt, now) {
      if (reduced) {
        if (primed) return;
        primed = true;
        for (const u of updates) u(0, now);
        return;
      }
      const d = Math.min(dt, 100);   // вкладка спала — не швырять частицы через весь лист
      for (const u of updates) u(d, now);
    },
    destroy() {
      water.destroy({ children: true });
      sky.destroy({ children: true });
    }
  };
}
