import fs from 'node:fs';
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

const SITE = 'https://afkslime.com';

// Отчёты альфы (/alpha/<дата>/) — эндпоинты, а не страницы: sitemap их сам не видит, добавляем из docs/reports.
const reportsDir = new URL('../docs/reports/', import.meta.url);
const reportPages = fs.existsSync(reportsDir)
    ? fs.readdirSync(reportsDir)
        .map(f => f.match(/^alpha-(\d{4}-\d{2}-\d{2})\.html$/)?.[1])
        .filter(Boolean)
        .map(d => `${SITE}/alpha/${d}/`)
    : [];

// Лендинг afkslime.com (по образцу ../Farm-tg/site). Канонический адрес — прод-домен;
// тестовые адреса отдают ту же сборку.
export default defineConfig({
    site: SITE,
    trailingSlash: 'always',
    build: { format: 'directory' },
    integrations: [sitemap({ customPages: reportPages })]
});
