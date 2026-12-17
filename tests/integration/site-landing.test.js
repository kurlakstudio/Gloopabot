// Лендинг afkslime.com (site/dist) на Express сайта-клиента: выбор по домену SITE_HOST.
// БД не нужна: API здесь — только /api/config (имя бота из окружения).
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { createApp } = require('../../src/services/webServer');
const { createSiteStatic, parseHosts } = require('../../src/services/siteStatic');

const fakeHouseEvents = { subscribe: () => () => {}, start: async () => {}, stop: async () => {} };

function tmpDist(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gloopa-dist-'));
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  return dir;
}

describe('лендинг afkslime.com по домену', () => {
  let siteDir;
  let clientDir;
  const app = (site) => createApp({ db: {}, houseEvents: fakeHouseEvents, distDir: clientDir, services: {}, maps: null, site });

  beforeAll(() => {
    process.env.BOT_USERNAME = 'test_bot';
    siteDir = tmpDist({
      'index.html': '<h1>LANDING</h1>',
      'en/index.html': '<h1>LANDING EN</h1>',
      'alpha/2026-12-17/index.html': '<h1>REPORT</h1>',
      '404.html': '<h1>NOT FOUND</h1>',
      '_astro/hero.abc123.webp': 'img'
    });
    clientDir = tmpDist({ 'index.html': '<div id="root">CLIENT</div>' });
  });

  afterAll(() => {
    delete process.env.BOT_USERNAME;
    fs.rmSync(siteDir, { recursive: true, force: true });
    fs.rmSync(clientDir, { recursive: true, force: true });
  });

  test('хост из SITE_HOST (и www) — лендинг, его страницы и отчёты', async () => {
    const a = app(createSiteStatic({ distDir: siteDir, hosts: 'afkslime.com, www.afkslime.com' }));
    expect((await request(a).get('/').set('Host', 'afkslime.com')).text).toContain('LANDING');
    expect((await request(a).get('/').set('Host', 'www.afkslime.com')).text).toContain('LANDING');
    expect((await request(a).get('/en/').set('Host', 'afkslime.com')).text).toContain('LANDING EN');
    const report = await request(a).get('/alpha/2026-12-17/').set('Host', 'afkslime.com');
    expect(report.text).toContain('REPORT');
    expect(report.headers['cache-control']).toBe('public, max-age=0, must-revalidate');
  });

  test('ассеты с хэшем кэшируются навсегда; чужой путь — 404 лендинга, а не клиент игры', async () => {
    const a = app(createSiteStatic({ distDir: siteDir, hosts: 'afkslime.com' }));
    const img = await request(a).get('/_astro/hero.abc123.webp').set('Host', 'afkslime.com');
    expect(img.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    const missing = await request(a).get('/slime/42').set('Host', 'afkslime.com');
    expect(missing.status).toBe(404);
    expect(missing.text).toContain('NOT FOUND');
  });

  test('/health и /api/* на домене лендинга идут дальше, как раньше', async () => {
    const a = app(createSiteStatic({ distDir: siteDir, hosts: 'afkslime.com' }));
    expect((await request(a).get('/health').set('Host', 'afkslime.com')).body).toEqual({ ok: true });
    expect((await request(a).get('/api/config').set('Host', 'afkslime.com')).body.botUsername).toBe('test_bot');
  });

  test('регрессия: другие хосты (test.afkslime.com, localhost) — клиент игры, SPA на любом пути', async () => {
    const a = app(createSiteStatic({ distDir: siteDir, hosts: 'afkslime.com' }));
    expect((await request(a).get('/').set('Host', 'test.afkslime.com')).text).toContain('CLIENT');
    expect((await request(a).get('/slime/42').set('Host', 'localhost')).text).toContain('CLIENT');
  });

  test('регрессия: без SITE_HOST или без сборки лендинг выключен — клиент на всех хостах', async () => {
    const noHost = createSiteStatic({ distDir: siteDir, hosts: '' });
    expect(noHost.enabled).toBe(false);
    expect((await request(app(noHost)).get('/').set('Host', 'afkslime.com')).text).toContain('CLIENT');
    const noBuild = createSiteStatic({ distDir: '/nonexistent', hosts: 'afkslime.com' });
    expect(noBuild.enabled).toBe(false);
    expect((await request(app(noBuild)).get('/').set('Host', 'afkslime.com')).text).toContain('CLIENT');
  });

  test('клиент игры на других хостах — X-Robots-Tag: noindex; лендинг индексируется', async () => {
    const a = app(createSiteStatic({ distDir: siteDir, hosts: 'afkslime.com, www.afkslime.com' }));
    for (const host of ['test.afkslime.com', 'gloopabot.herokuapp.com', 'localhost']) {
      const res = await request(a).get('/').set('Host', host);
      expect(res.text).toContain('CLIENT');
      expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    }
    expect((await request(a).get('/robots.txt').set('Host', 'test.afkslime.com')).headers['x-robots-tag']).toBe('noindex, nofollow');
    for (const p of ['/', '/en/', '/alpha/2026-12-17/', '/_astro/hero.abc123.webp']) {
      expect((await request(a).get(p).set('Host', 'afkslime.com')).headers['x-robots-tag']).toBeUndefined();
    }
  });

  test('без SITE_HOST (тестовое приложение) — noindex на всех хостах; без сборки домен лендинга не закрывается', async () => {
    const noHost = createSiteStatic({ distDir: siteDir, hosts: '' });
    expect((await request(app(noHost)).get('/').set('Host', 'test.afkslime.com')).headers['x-robots-tag']).toBe('noindex, nofollow');
    const noBuild = createSiteStatic({ distDir: '/nonexistent', hosts: 'afkslime.com' });
    expect((await request(app(noBuild)).get('/').set('Host', 'afkslime.com')).headers['x-robots-tag']).toBeUndefined();
    expect((await request(app(noBuild)).get('/').set('Host', 'test.afkslime.com')).headers['x-robots-tag']).toBe('noindex, nofollow');
  });

  test('parseHosts: через запятую, без пробелов и регистра', () => {
    expect([...parseHosts(' AFKslime.com ,www.afkslime.com,, ')]).toEqual(['afkslime.com', 'www.afkslime.com']);
    expect(parseHosts(undefined).size).toBe(0);
  });
});
