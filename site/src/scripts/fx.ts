/**
 * Живые эффекты лендинга: параллакс героя (мышь + прокрутка), пыльца в лучах солнца (как погода
 * «ясно» летом на карте клиента, web/src/components/mapWeather.ts), цифры альфы набегают с нуля.
 * «Уменьшить движение» — ничего из этого не запускается. Всё стоит на паузе, когда героя не видно.
 */
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const hero = document.querySelector<HTMLElement>('.hero');

let heroVisible = true;
if (hero && 'IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => { heroVisible = e.isIntersecting; }).observe(hero);
}

/* ── Параллакс: CSS читает --mx, --my (-1…1 от центра) и --sy (прокрутка, px) ── */
if (hero && !reduce) {
    let tx = 0, ty = 0, x = 0, y = 0, raf = 0;
    const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
    const tick = () => {
        x += (tx - x) * 0.06;
        y += (ty - y) * 0.06;
        hero.style.setProperty('--mx', x.toFixed(4));
        hero.style.setProperty('--my', y.toFixed(4));
        raf = Math.abs(tx - x) + Math.abs(ty - y) > 0.001 ? requestAnimationFrame(tick) : 0;
    };
    const kick = () => { if (!raf) raf = requestAnimationFrame(tick); };
    if (fine) {
        hero.addEventListener('pointermove', (e) => {
            const r = hero.getBoundingClientRect();
            tx = ((e.clientX - r.left) / r.width - 0.5) * 2;
            ty = ((e.clientY - r.top) / r.height - 0.5) * 2;
            kick();
        });
        hero.addEventListener('pointerleave', () => { tx = 0; ty = 0; kick(); });
    }
    // Прокрутка: ограничена высотой героя, чтобы при быстром возврате наверх не застревало старое значение
    let sraf = 0;
    const onScroll = () => {
        if (sraf) return;
        sraf = requestAnimationFrame(() => {
            hero.style.setProperty('--sy', String(Math.round(Math.min(scrollY, hero.offsetHeight))));
            sraf = 0;
        });
    };
    addEventListener('scroll', onScroll, { passive: true });
    onScroll();
}

/* ── Пыльца: тёплые точки плывут вверх, покачиваются и мерцают ── */
const canvas = document.querySelector<HTMLCanvasElement>('[data-pollen]');
if (canvas && !reduce) {
    const ctx = canvas.getContext('2d')!;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    let W = 0, H = 0;
    type P = { x: number; y: number; r: number; vy: number; vx: number; ph: number; tw: number };
    let ps: P[] = [];
    const spawn = (anyY: boolean): P => ({
        x: Math.random() * W, y: anyY ? Math.random() * H : H + 10,
        r: 1 + Math.random() * 2.6, vy: 6 + Math.random() * 14, vx: (Math.random() - 0.5) * 6,
        ph: Math.random() * Math.PI * 2, tw: 0.6 + Math.random() * 1.4
    });
    const resize = () => {
        const r = canvas.getBoundingClientRect();
        W = r.width; H = r.height;
        canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const n = Math.round(Math.min(46, W * H / 22000));
        ps = Array.from({ length: n }, () => spawn(true));
    };
    resize();
    addEventListener('resize', resize);
    let last = performance.now();
    const frame = (now: number) => {
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        if (heroVisible && !document.hidden) {
            ctx.clearRect(0, 0, W, H);
            for (const p of ps) {
                p.y -= p.vy * dt;
                p.x += (p.vx + Math.sin(now / 900 + p.ph) * 8) * dt;
                if (p.y < -10) Object.assign(p, spawn(false));
                const a = 0.35 + 0.35 * Math.sin(now / 500 * p.tw + p.ph);
                const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 3);
                g.addColorStop(0, `rgba(255, 246, 200, ${a})`);
                g.addColorStop(1, 'rgba(255, 226, 150, 0)');
                ctx.fillStyle = g;
                ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 3, 0, Math.PI * 2); ctx.fill();
            }
        }
        requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
}

/* ── Цифры альфы набегают с нуля, когда блок показался ── */
const nums = document.querySelectorAll<HTMLElement>('[data-count]');
if (nums.length && !reduce && 'IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
        for (const e of entries) {
            if (!e.isIntersecting) continue;
            io.unobserve(e.target);
            const el = e.target as HTMLElement;
            const text = el.dataset.count || '';
            const target = Number(text.replace(/\D/g, ''));
            const sep = text.match(/\d(\D)\d{3}\b/)?.[1] ?? '';
            if (!target || /[^\d\s  ]/.test(text)) continue;
            const fmt = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
            const t0 = performance.now(), dur = 1400;
            const step = (now: number) => {
                const k = Math.min(1, (now - t0) / dur);
                el.textContent = fmt(Math.round(target * (1 - Math.pow(1 - k, 3))));
                if (k < 1) requestAnimationFrame(step);
            };
            el.textContent = fmt(0);
            requestAnimationFrame(step);
        }
    }, { threshold: 0.6 });
    nums.forEach((n) => io.observe(n));
}
