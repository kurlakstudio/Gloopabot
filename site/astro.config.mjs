import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Лендинг afkslime.com (по образцу ../Farm-tg/site). Канонический адрес — прод-домен;
// тестовые адреса отдают ту же сборку.
export default defineConfig({
    site: 'https://afkslime.com',
    trailingSlash: 'always',
    build: { format: 'directory' },
    integrations: [sitemap()]
});
