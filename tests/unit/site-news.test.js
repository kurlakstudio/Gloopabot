/**
 * Новости лендинга без деплоя (src/services/siteNews.js, общий с Farm-tg): разметка, проверка ввода,
 * подстановка в оболочку и роутер целиком — на поднятом Express с хранилищем в памяти.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const {
    renderBody, slugify, isValidSlug, sniffImage, validateInput, fillShell, safeUrl, createSiteNewsRouter
} = require('../../src/services/siteNews');

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 2)]);

describe('siteNews: разметка текста', () => {
    test('абзацы, подзаголовок, список, жирный, ссылки', () => {
        const html = renderBody('Первый **важный** абзац\nвторая строка\n\n## Раздел\n\n- раз\n- [гайд](/gaid/shahta/)\n\nСсылка [сайт](https://farmfun.games/).');
        expect(html).toContain('<p>Первый <strong>важный</strong> абзац<br>вторая строка</p>');
        expect(html).toContain('<h2>Раздел</h2>');
        expect(html).toContain('<ul><li>раз</li><li><a href="/gaid/shahta/">гайд</a></li></ul>');
        expect(html).toContain('<a href="https://farmfun.games/" rel="noopener">сайт</a>');
    });

    test('HTML автора экранируется, опасные ссылки не становятся ссылками', () => {
        const html = renderBody('<script>alert(1)</script> [x](javascript:alert(1)) [y](//evil.com)');
        expect(html).not.toContain('<script>');
        expect(html).toContain('&lt;script&gt;');
        expect(html).not.toMatch(/href="javascript/);
        expect(html).not.toContain('href="//evil.com"');
    });

    test('safeUrl: только http(s) и путь от корня', () => {
        expect(safeUrl('/gaid/shahta/')).toBe('/gaid/shahta/');
        expect(safeUrl('https://t.me/FarmFun_bot')).toBe('https://t.me/FarmFun_bot');
        expect(safeUrl('javascript:alert(1)')).toBeNull();
        expect(safeUrl('//evil.com')).toBeNull();
        expect(safeUrl('"><img')).toBeNull();
    });
});

describe('siteNews: слаги и картинки', () => {
    test('слаг из русского заголовка — латиница через дефисы', () => {
        expect(slugify('Кооп-шахта: гайд вышел!')).toBe('koop-shahta-gayd-vyshel');
        expect(slugify('FarmFun Mine guide')).toBe('farmfun-mine-guide');
        expect(isValidSlug('koop-shahta')).toBe(true);
        expect(isValidSlug('shell')).toBe(false);
        expect(isValidSlug('Bad Slug')).toBe(false);
    });

    test('тип картинки — по сигнатуре, а не по заголовку', () => {
        expect(sniffImage(JPEG)).toBe('image/jpeg');
        expect(sniffImage(PNG)).toBe('image/png');
        expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    });
});

describe('siteNews: проверка ввода', () => {
    test('нужны язык и заголовок; слаг строится сам', () => {
        expect(validateInput({ title: 'X' }, ['ru', 'en']).ok).toBe(false);
        expect(validateInput({ lang: 'ru' }, ['ru', 'en']).ok).toBe(false);
        const v = validateInput({ lang: 'ru', title: 'Гайд по шахте' }, ['ru', 'en']);
        expect(v.ok).toBe(true);
        expect(v.value.slug).toBe('gayd-po-shahte');
    });

    test('плохие ссылка, слаг, дата и слишком длинный заголовок отклоняются', () => {
        const L = ['ru'];
        expect(validateInput({ lang: 'ru', title: 'a', link_url: 'javascript:x' }, L).ok).toBe(false);
        expect(validateInput({ lang: 'ru', title: 'a', slug: 'admin' }, L).ok).toBe(false);
        expect(validateInput({ lang: 'ru', title: 'a', published_at: 'вчера' }, L).ok).toBe(false);
        expect(validateInput({ lang: 'ru', title: 'a'.repeat(200) }, L).ok).toBe(false);
    });

    test('частичное изменение проверяет только присланное', () => {
        const v = validateInput({ description: 'новое' }, ['ru'], { partial: true });
        expect(v).toEqual({ ok: true, value: { description: 'новое' } });
    });
});

describe('siteNews: оболочка', () => {
    const shell = '<html><head><title>%%NEWS_TITLE%% — FarmFun</title><meta name="description" content="%%NEWS_DESC%%">' +
        '<link rel="canonical" href="https://farmfun.games/novosti/shell/"><meta property="og:url" content="https://farmfun.games/novosti/shell/">' +
        '<meta property="og:image" content="https://farmfun.games/og.jpg"><meta property="og:image:width" content="1200">' +
        '<meta property="og:image:height" content="630"></head><body><a href="/novosti/">Новости</a>%%NEWS_SLOT%%</body></html>';

    test('canonical, og:url, og:image и метки подставлены, текст экранирован', () => {
        const html = fillShell(shell, {
            title: 'Шахта <вышла>', description: 'Описание "в кавычках"', path: '/novosti/shahta/', shellPath: '/novosti/shell/',
            siteUrl: 'https://farmfun.games', image: '/novosti/img/1-abc.jpg', slotHtml: '<h1>OK</h1>', jsonLd: { '@type': 'NewsArticle' }
        });
        expect(html).toContain('<title>Шахта &lt;вышла&gt; — FarmFun</title>');
        expect(html).toContain('content="Описание &quot;в кавычках&quot;"');
        expect(html).toContain('<link rel="canonical" href="https://farmfun.games/novosti/shahta/">');
        expect(html).toContain('<meta property="og:url" content="https://farmfun.games/novosti/shahta/">');
        expect(html).toContain('<meta property="og:image" content="https://farmfun.games/novosti/img/1-abc.jpg">');
        expect(html).not.toContain('og:image:width');
        expect(html).not.toContain('/novosti/shell/');
        expect(html).toContain('<a href="/novosti/">Новости</a><h1>OK</h1>');
        expect(html).toContain('<script type="application/ld+json">{"@type":"NewsArticle"}</script></head>');
    });
});

/** Хранилище в памяти с тем же интерфейсом, что createNewsStore. */
function memoryStore() {
    const rows = [];
    let seq = 0;
    const pub = r => {
        const { image, ...rest } = r;
        return { ...rest, has_image: Boolean(image) };
    };
    return {
        rows,
        async list(lang, { limit = 100, includeFuture = false } = {}) {
            return rows.filter(r => (!lang || r.lang === lang) && (includeFuture || new Date(r.published_at) <= new Date()))
                .sort((a, b) => new Date(b.published_at) - new Date(a.published_at)).slice(0, limit).map(pub);
        },
        async getBySlug(lang, slug) {
            const r = rows.find(x => x.lang === lang && x.slug === slug && new Date(x.published_at) <= new Date());
            return r ? pub(r) : null;
        },
        async getById(id) { const r = rows.find(x => x.id === id); return r ? pub(r) : null; },
        async slugTaken(lang, slug, exceptId = null) { return rows.some(x => x.lang === lang && x.slug === slug && x.id !== exceptId); },
        async create(n) {
            const now = new Date().toISOString();
            const r = { id: ++seq, image: null, image_type: null, ...n, published_at: n.published_at || now, updated_at: now };
            rows.push(r);
            return pub(r);
        },
        async update(id, n) {
            const r = rows.find(x => x.id === id);
            if (!r) return null;
            Object.assign(r, n, { updated_at: new Date(Date.now() + 1000).toISOString() });
            return pub(r);
        },
        async setImage(id, buf, type) {
            const r = rows.find(x => x.id === id);
            if (!r) return null;
            Object.assign(r, { image: buf, image_type: type, updated_at: new Date(Date.now() + 2000).toISOString() });
            return pub(r);
        },
        async getImage(id) { const r = rows.find(x => x.id === id && x.image); return r ? { image: r.image, image_type: r.image_type, updated_at: r.updated_at } : null; },
        async remove(id) { const i = rows.findIndex(x => x.id === id); if (i < 0) return false; rows.splice(i, 1); return true; }
    };
}

describe('siteNews: роутер', () => {
    let server, base, store, dist, pings;
    const TOKEN = 'test-token-123';
    const auth = { Authorization: `Bearer ${TOKEN}` };

    beforeAll(async () => {
        dist = fs.mkdtempSync(path.join(os.tmpdir(), 'site-news-'));
        const shell = l => `<html><head><title>%%NEWS_TITLE%%</title><meta name="description" content="%%NEWS_DESC%%">` +
            `<link rel="canonical" href="https://farmfun.games${l}"></head><body>%%NEWS_SLOT%%</body></html>`;
        for (const p of ['novosti/shell', 'en/news/shell']) {
            fs.mkdirSync(path.join(dist, p), { recursive: true });
            fs.writeFileSync(path.join(dist, p, 'index.html'), shell(`/${p}/`));
        }
        fs.writeFileSync(path.join(dist, '404.html'), '<h1>404</h1>');
        fs.writeFileSync(path.join(dist, 'e74fbe0d4da7ab63cc1c9d7ef5ce9ae2.txt'), 'e74fbe0d4da7ab63cc1c9d7ef5ce9ae2');
        store = memoryStore();
        pings = [];
        const fetchImpl = async (url, opts) => { pings.push(JSON.parse(opts.body)); return { status: 200 }; };
        const { router } = createSiteNewsRouter({
            store, distDir: dist, siteUrl: 'https://farmfun.games', siteName: 'FarmFun', token: TOKEN, pingIndexNow: true, fetchImpl,
            langs: { ru: { base: '/novosti/', shell: '/novosti/shell/' }, en: { base: '/en/news/', shell: '/en/news/shell/' } }
        });
        const app = express();
        app.use(express.json());
        app.use(router);
        app.use((req, res) => res.status(404).send('fallthrough'));
        await new Promise(r => { server = app.listen(0, r); });
        base = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(() => {
        server.close();
        fs.rmSync(dist, { recursive: true, force: true });
    });

    const post = (body, headers = auth) => fetch(`${base}/api/site-news`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    test('без токена публиковать нельзя', async () => {
        expect((await post({ lang: 'ru', title: 'x' }, {})).status).toBe(401);
        expect((await post({ lang: 'ru', title: 'x' }, { Authorization: 'Bearer wrong' })).status).toBe(401);
    });

    test('публикация → страница новости, список, sitemap, IndexNow', async () => {
        const r = await post({ lang: 'ru', title: 'Вышел гайд по шахте', description: 'Всё о шахте', body: 'Текст **гайда**', link_url: '/gaid/shahta/', link_text: 'Читать гайд' });
        expect(r.status).toBe(201);
        const n = await r.json();
        expect(n.url).toBe('/novosti/vyshel-gayd-po-shahte/');

        const page = await fetch(`${base}${n.url}`);
        expect(page.status).toBe(200);
        const html = await page.text();
        expect(html).toContain('<title>Вышел гайд по шахте</title>');
        expect(html).toContain('href="https://farmfun.games/novosti/vyshel-gayd-po-shahte/"');
        expect(html).toContain('<strong>гайда</strong>');
        expect(html).toContain('href="/gaid/shahta/">Читать гайд →');
        expect(html).toContain('"@type":"NewsArticle"');

        const list = await (await fetch(`${base}/novosti/`)).text();
        expect(list).toContain('href="/novosti/vyshel-gayd-po-shahte/"');

        const sm = await (await fetch(`${base}/news-sitemap.xml`)).text();
        expect(sm).toContain('<loc>https://farmfun.games/novosti/vyshel-gayd-po-shahte/</loc>');
        expect(sm).toContain('<loc>https://farmfun.games/en/news/</loc>');

        expect(pings[0].urlList).toContain('https://farmfun.games/novosti/vyshel-gayd-po-shahte/');
        expect(pings[0].key).toBe('e74fbe0d4da7ab63cc1c9d7ef5ce9ae2');
    });

    test('картинка: только настоящие JPEG/PNG/WebP, отдаётся с вечным кэшем', async () => {
        const n = await (await post({ lang: 'en', title: 'Mine guide is out' })).json();
        const bad = await fetch(`${base}/api/site-news/${n.id}/image`, { method: 'PUT', headers: { ...auth, 'Content-Type': 'image/png' }, body: Buffer.from('<svg/>') });
        expect(bad.status).toBe(415);
        const ok = await fetch(`${base}/api/site-news/${n.id}/image`, { method: 'PUT', headers: { ...auth, 'Content-Type': 'image/jpeg' }, body: JPEG });
        expect(ok.status).toBe(200);
        const withImg = await ok.json();
        expect(withImg.image).toMatch(/^\/novosti\/img\/\d+-[0-9a-z]+\.jpg$/);
        const img = await fetch(`${base}${withImg.image}`);
        expect(img.status).toBe(200);
        expect(img.headers.get('content-type')).toBe('image/jpeg');
        expect(img.headers.get('cache-control')).toContain('immutable');
        const page = await (await fetch(`${base}/en/news/mine-guide-is-out/`)).text();
        expect(page).toContain(`src="${withImg.image}"`);
    });

    test('без слэша — 301, оболочка и неизвестная новость — 404', async () => {
        const r = await fetch(`${base}/novosti`, { redirect: 'manual' });
        expect(r.status).toBe(301);
        expect(r.headers.get('location')).toBe('/novosti/');
        const r2 = await fetch(`${base}/novosti/vyshel-gayd-po-shahte`, { redirect: 'manual' });
        expect(r2.headers.get('location')).toBe('/novosti/vyshel-gayd-po-shahte/');
        expect((await fetch(`${base}/novosti/shell/`)).status).toBe(404);
        expect((await fetch(`${base}/novosti/net-takoy/`)).status).toBe(404);
    });

    test('публичный API без текста, админка — noindex', async () => {
        const items = await (await fetch(`${base}/api/site-news?lang=ru&limit=3`)).json();
        expect(items.length).toBe(1);
        expect(items[0].body).toBeUndefined();
        const admin = await fetch(`${base}/novosti/admin/`);
        expect(admin.status).toBe(200);
        expect(admin.headers.get('x-robots-tag')).toContain('noindex');
    });

    test('новость с будущей датой не видна до срока', async () => {
        const future = new Date(Date.now() + 86400000).toISOString();
        const n = await (await post({ lang: 'ru', title: 'Завтрашняя', published_at: future })).json();
        expect((await fetch(`${base}${n.url}`)).status).toBe(404);
        const all = await (await fetch(`${base}/api/site-news/all`, { headers: auth })).json();
        expect(all.some(x => x.id === n.id)).toBe(true);
    });

    test('занятый слаг: явный — 409, автоматический — получает суффикс', async () => {
        expect((await post({ lang: 'ru', title: 'Дубль', slug: 'vyshel-gayd-po-shahte' })).status).toBe(409);
        const n = await (await post({ lang: 'ru', title: 'Вышел гайд по шахте' })).json();
        expect(n.slug).toMatch(/^vyshel-gayd-po-shahte-[0-9a-z]+$/);
    });

    test('изменение и удаление', async () => {
        const n = await (await post({ lang: 'ru', title: 'Временная' })).json();
        const upd = await fetch(`${base}/api/site-news/${n.id}`, { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ description: 'Новое описание' }) });
        expect((await upd.json()).description).toBe('Новое описание');
        const del = await fetch(`${base}/api/site-news/${n.id}`, { method: 'DELETE', headers: auth });
        expect(del.status).toBe(200);
        expect((await fetch(`${base}${n.url}`)).status).toBe(404);
    });
});

describe('siteNews + siteStatic: домен лендинга', () => {
    const request = require('supertest');
    const { createSiteStatic } = require('../../src/services/siteStatic');
    let app, dist;

    beforeAll(() => {
        dist = fs.mkdtempSync(path.join(os.tmpdir(), 'site-news-static-'));
        fs.mkdirSync(path.join(dist, 'novosti', 'shell'), { recursive: true });
        fs.writeFileSync(path.join(dist, 'novosti', 'shell', 'index.html'), '<title>%%NEWS_TITLE%%</title>%%NEWS_SLOT%%');
        fs.writeFileSync(path.join(dist, 'index.html'), '<h1>landing</h1>');
        const { router } = createSiteNewsRouter({
            store: memoryStore(), distDir: dist, siteUrl: 'https://afkslime.com', siteName: 'AFK Slime', token: 't', pingIndexNow: false,
            langs: { ru: { base: '/novosti/', shell: '/novosti/shell/' } }
        });
        const site = createSiteStatic({ distDir: dist, hosts: 'afkslime.com', news: router });
        app = express();
        app.use(site.middleware);
        app.use('/api', (req, res) => res.json({ game: true }));
        app.get('*', (req, res) => res.send('game client'));
    });

    afterAll(() => fs.rmSync(dist, { recursive: true, force: true }));

    test('на домене лендинга /api/site-news — новости, прочий /api — игра', async () => {
        const news = await request(app).get('/api/site-news?lang=ru').set('Host', 'afkslime.com');
        expect(news.status).toBe(200);
        expect(Array.isArray(news.body)).toBe(true);
        const game = await request(app).get('/api/state').set('Host', 'afkslime.com');
        expect(game.body).toEqual({ game: true });
    });

    test('публикация по токену и страница новости на домене лендинга', async () => {
        const r = await request(app).post('/api/site-news').set('Host', 'afkslime.com').set('Authorization', 'Bearer t')
            .send({ lang: 'ru', title: 'Указы в альфе' });
        expect(r.status).toBe(201);
        const page = await request(app).get(r.body.url).set('Host', 'afkslime.com');
        expect(page.status).toBe(200);
        expect(page.text).toContain('Указы в альфе');
        expect((await request(app).get('/').set('Host', 'afkslime.com')).text).toContain('landing');
    });

    test('на других хостах новостей нет — там клиент игры', async () => {
        const r = await request(app).get('/novosti/').set('Host', 'test.afkslime.com');
        expect(r.text).toBe('game client');
        expect(r.headers['x-robots-tag']).toContain('noindex');
    });
});
