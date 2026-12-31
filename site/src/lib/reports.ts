/**
 * Отчёты альфы — docs/reports/alpha-YYYY-MM-DD.html. Читаются при сборке: страница
 * /alpha/<дата>/ отдаёт файл как есть, главная показывает список и цифры свежего отчёта.
 * Новый отчёт в docs/reports → появляется на сайте со следующей сборкой, код не трогаем.
 * Английский перевод — тот же файл в docs/reports/en, страница /en/alpha/<дата>/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { goatcounterScript } from './analytics';

export const REPORTS_DIR = fileURLToPath(new URL('../../../docs/reports/', import.meta.url));

export type ReportLang = 'ru' | 'en';
export interface Kpi { value: string; label: string; delta: string }
/** lang — язык самого файла; translated — есть и русская, и английская версия */
export interface Report { date: string; lang: ReportLang; translated: boolean; title: string; headline: string; summary: string; html: string; kpis: Kpi[] }

const strip = (s: string) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

export function parseReport(date: string, html: string, lang: ReportLang = 'ru', translated = false): Report {
    const title = strip(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? date).replace(/^(?:Альфа Gloopabot|Gloopabot alpha):\s*/i, '');
    const cap = title.charAt(0).toUpperCase() + title.slice(1);
    const headline = strip(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? title);
    // Первый абзац после <h1> — описание для поиска и превью ссылки
    const summary = strip(html.match(/<\/h1>\s*<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? headline);
    const kpis: Kpi[] = [];
    const re = /<div class="kpi"><b>([\s\S]*?)<\/b><span>([\s\S]*?)<\/span>(?:<small>([\s\S]*?)<\/small>)?<\/div>/g;
    for (const m of html.matchAll(re)) kpis.push({ value: strip(m[1]), label: strip(m[2]), delta: strip(m[3] ?? '') });
    return { date, lang, translated, title: cap, headline, summary, html, kpis };
}

/** Все отчёты, свежий первым. Для 'en' — переводы; отчёт без перевода остаётся на русском. */
export function loadReports(lang: ReportLang = 'ru', dir = REPORTS_DIR): Report[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
        .map(f => f.match(/^alpha-(\d{4}-\d{2}-\d{2})\.html$/)?.[1])
        .filter((d): d is string => Boolean(d))
        .sort().reverse()
        .map(d => {
            const en = path.join(dir, 'en', `alpha-${d}.html`);
            const translated = fs.existsSync(en);
            const use: ReportLang = lang === 'en' && translated ? 'en' : 'ru';
            return parseReport(d, fs.readFileSync(use === 'en' ? en : path.join(dir, `alpha-${d}.html`), 'utf8'), use, translated);
        });
}

/** Адрес отчёта на сайте */
export const reportPath = (date: string, lang: ReportLang) => `${lang === 'en' ? '/en' : ''}/alpha/${date}/`;

/** 2026-12-17 → «17 декабря» / «December 17» */
export function formatDate(date: string, lang: 'ru' | 'en'): string {
    const d = new Date(`${date}T12:00:00Z`);
    return d.toLocaleDateString(lang === 'ru' ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'long', timeZone: 'UTC' });
}

/**
 * Отчёты пишутся как артефакты claude.ai и ссылаются друг на друга их адресами. На сайте такие
 * ссылки ведут на /alpha/<дата>/: новый отчёт со ссылкой на прошлый — добавить сюда его артефакт.
 */
export const ARTIFACT_DATES: Record<string, string> = {
    TGUWpfHhXgszVfc2Jz8W1p: '2026-12-12',
    '6pg6buqtMmLgUzcYMhHkyz': '2026-12-13',
    CQqwHoMcRGf2u9gYZHm1Zz: '2026-12-14',
    TE7BBBCJ2ZD9H6KuT6cFUh: '2026-12-15',
    '5dUDCQzzY4VGGtRzUnJzGc': '2026-12-17'
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const cut = (s: string, n = 160) => (s.length <= n ? s : s.slice(0, s.lastIndexOf(' ', n - 1)).replace(/[,;:—–-]$/, '').trim() + '…');

/**
 * HTML отчёта для сайта: тот же файл, плюс то, что нужно поиску и превью — заголовок с названием
 * игры, description, canonical, Open Graph, ссылка на главную; ссылки на артефакты → /alpha/<дата>/.
 */
export function reportPage(r: Report, site: string, siteName: string): string {
    const en = r.lang === 'en';
    const abs = (lang: ReportLang) => new URL(reportPath(r.date, lang), site).href;
    const url = abs(r.lang);
    const title = `${r.headline} | ${siteName}`;
    const desc = cut(r.summary);
    const head = [
        `<meta name="description" content="${esc(desc)}">`,
        `<link rel="canonical" href="${url}">`,
        ...(r.translated ? [
            `<link rel="alternate" hreflang="ru" href="${abs('ru')}">`,
            `<link rel="alternate" hreflang="en" href="${abs('en')}">`,
            `<link rel="alternate" hreflang="x-default" href="${abs('ru')}">`
        ] : []),
        `<meta property="og:type" content="article">`,
        `<meta property="og:site_name" content="${esc(siteName)}">`,
        `<meta property="og:title" content="${esc(title)}">`,
        `<meta property="og:description" content="${esc(desc)}">`,
        `<meta property="og:url" content="${url}">`,
        `<meta property="og:locale" content="${en ? 'en_US' : 'ru_RU'}">`,
        `<meta property="og:image" content="${new URL('/og.jpg', site).href}">`,
        `<meta name="twitter:card" content="summary_large_image">`,
        `<link rel="icon" href="/favicon.png">`,
        `<script>${goatcounterScript()}</script>`,
        `<script type="application/ld+json">${JSON.stringify({
            '@context': 'https://schema.org', '@type': 'BlogPosting', headline: r.headline, description: desc,
            datePublished: r.date, inLanguage: r.lang, url, image: new URL('/og.jpg', site).href,
            isPartOf: { '@type': 'VideoGame', name: siteName, url: new URL('/', site).href }
        }).replace(/</g, '\\u003c')}</script>`
    ].join('\n');
    const back = `<nav style="max-width:980px;margin:0 auto;padding:14px 20px 0;font:800 15px/1.4 Nunito,system-ui,sans-serif">`
        + `<a href="${en ? '/en/' : '/'}" style="color:inherit;text-decoration:none">← ${esc(siteName)} — ${en ? 'a slime game in Telegram' : 'игра про слаймов в Telegram'}</a>`
        + ` · <a href="${en ? '/en/' : '/'}#reports" style="color:inherit">${en ? 'all alpha reports' : 'все отчёты альфы'}</a>`
        + (r.translated ? ` · <a href="${reportPath(r.date, en ? 'ru' : 'en')}" hreflang="${en ? 'ru' : 'en'}" lang="${en ? 'ru' : 'en'}" style="color:inherit">${en ? 'По-русски' : 'In English'}</a>` : '')
        + `</nav>`;
    return r.html
        .replace(/<title>[\s\S]*?<\/title>/i, `<title>${esc(title)}</title>`)
        .replace(/<\/head>/i, `${head}\n</head>`)
        .replace(/<body([^>]*)>/i, `<body$1>\n${back}`)
        .replace(/https:\/\/claude\.ai\/artifact\/([A-Za-z0-9]+)/g, (m: string, id: string) => (ARTIFACT_DATES[id] ? `/alpha/${ARTIFACT_DATES[id]}/` : m));
}
