/**
 * Отчёты альфы — docs/reports/alpha-YYYY-MM-DD.html. Читаются при сборке: страница
 * /alpha/<дата>/ отдаёт файл как есть, главная показывает список и цифры свежего отчёта.
 * Новый отчёт в docs/reports → появляется на сайте со следующей сборкой, код не трогаем.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPORTS_DIR = fileURLToPath(new URL('../../../docs/reports/', import.meta.url));

export interface Kpi { value: string; label: string; delta: string }
export interface Report { date: string; title: string; headline: string; html: string; kpis: Kpi[] }

const strip = (s: string) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

export function parseReport(date: string, html: string): Report {
    const title = strip(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? date).replace(/^Альфа Gloopabot:\s*/i, '');
    const cap = title.charAt(0).toUpperCase() + title.slice(1);
    const headline = strip(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? title);
    const kpis: Kpi[] = [];
    const re = /<div class="kpi"><b>([\s\S]*?)<\/b><span>([\s\S]*?)<\/span>(?:<small>([\s\S]*?)<\/small>)?<\/div>/g;
    for (const m of html.matchAll(re)) kpis.push({ value: strip(m[1]), label: strip(m[2]), delta: strip(m[3] ?? '') });
    return { date, title: cap, headline, html, kpis };
}

/** Все отчёты, свежий первым */
export function loadReports(dir = REPORTS_DIR): Report[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
        .map(f => f.match(/^alpha-(\d{4}-\d{2}-\d{2})\.html$/)?.[1])
        .filter((d): d is string => Boolean(d))
        .sort().reverse()
        .map(d => parseReport(d, fs.readFileSync(path.join(dir, `alpha-${d}.html`), 'utf8')));
}

/** 2026-12-17 → «17 декабря» / «December 17» */
export function formatDate(date: string, lang: 'ru' | 'en'): string {
    const d = new Date(`${date}T12:00:00Z`);
    return d.toLocaleDateString(lang === 'ru' ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'long', timeZone: 'UTC' });
}
