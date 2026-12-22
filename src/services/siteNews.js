/**
 * siteNews — новости на SEO-сайте без деплоя (farm-seo, 22.12.2026).
 *
 * Новость живёт в БД (таблица site_news, картинка — BYTEA: файловая система Heroku эфемерна),
 * страницы собирает сервер, но в оформлении сайта: Astro при сборке делает «оболочку»
 * (site/src/pages/novosti/shell.astro, en/news/shell.astro) с метками %%NEWS_TITLE%%,
 * %%NEWS_DESC%% и %%NEWS_SLOT%%, сюда подставляется содержимое. Шапка, подвал, кнопка
 * «Играть», Метрика и стили — те же, что у всего сайта.
 *
 *   GET  /novosti/, /novosti/<slug>/           — RU (en: /en/news/…)
 *   GET  /novosti/img/<id>-<v>.<ext>           — картинка (кэш навсегда, v меняется при замене)
 *   GET  /news-sitemap.xml                     — карта новостей (ссылка в robots.txt)
 *   GET  /novosti/admin/                       — мини-админка (noindex), работает через API ниже
 *   GET  /api/site-news?lang=ru&limit=3        — публичный список (виджет на главной)
 *   POST /api/site-news                        — создать (JSON), токен
 *   PUT  /api/site-news/:id                    — изменить (JSON), токен
 *   PUT  /api/site-news/:id/image              — картинка: сырое тело image/jpeg|png|webp ≤ 3 МБ, токен
 *   DELETE /api/site-news/:id                  — удалить, токен
 *   GET  /api/site-news/all                    — всё для админки, токен
 *
 * Токен — env SITE_NEWS_TOKEN (заголовок `Authorization: Bearer …` или `X-News-Token`).
 * Нет токена в env — запись выключена (503), чтение работает.
 * IndexNow — только на проде (env SITE_HOST), ключ — файл <32 hex>.txt в dist.
 *
 * Модуль не зависит от игры: тот же файл стоит в Farm-tg (farmfun.games). Здесь таблицу создаёт
 * миграция sql/migrations/0055_site_news.sql (autoSchema: false).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const LOG = '[SITE_NEWS]';
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const RESERVED_SLUGS = new Set(['shell', 'list-shell', 'admin', 'img']);
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const LIMITS = { title: 120, description: 300, body: 20000, slug: 80, linkText: 80, imageAlt: 200, url: 500 };

// ─── текст ────────────────────────────────────────────────────────────────────

function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Ссылка безопасна: http(s) или путь от корня сайта. */
function safeUrl(url) {
    const u = String(url || '').trim();
    if (/^https?:\/\/[^\s"'<>]+$/i.test(u) || /^\/(?!\/)[^\s"'<>]*$/.test(u)) return u;
    return null;
}

/** **жирный** и [текст](url) поверх уже экранированной строки. */
function renderInline(text) {
    let html = escapeHtml(text);
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, rawUrl) => {
        // rawUrl уже экранирован: &amp; обратно, чтобы проверить и снова экранировать один раз
        const url = safeUrl(rawUrl.replace(/&amp;/g, '&'));
        if (!url) return label;
        const ext = /^https?:/i.test(url) ? ' rel="noopener"' : '';
        return `<a href="${escapeHtml(url)}"${ext}>${label}</a>`;
    });
    return html;
}

/**
 * Простая разметка текста новости (без HTML от автора):
 * абзацы через пустую строку, «## » — подзаголовок, строки «- » — список, **жирный**, [ссылка](url).
 */
function renderBody(src) {
    const blocks = String(src || '').replace(/\r\n?/g, '\n').split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
    return blocks.map(block => {
        const lines = block.split('\n');
        if (lines.every(l => /^[-*]\s+/.test(l))) {
            return `<ul>${lines.map(l => `<li>${renderInline(l.replace(/^[-*]\s+/, ''))}</li>`).join('')}</ul>`;
        }
        const h = block.match(/^##\s+(.+)$/);
        if (h && lines.length === 1) return `<h2>${renderInline(h[1])}</h2>`;
        return `<p>${lines.map(renderInline).join('<br>')}</p>`;
    }).join('\n');
}

const TRANSLIT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };

/** Слаг из заголовка: латиница, цифры, дефисы. */
function slugify(text) {
    const s = String(text || '').toLowerCase().split('').map(c => TRANSLIT[c] ?? c).join('')
        .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
    return s || `news-${Date.now().toString(36)}`;
}

function isValidSlug(slug) {
    return typeof slug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length <= LIMITS.slug && !RESERVED_SLUGS.has(slug);
}

/** Тип картинки по первым байтам — не доверяем Content-Type. */
function sniffImage(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
    if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
    return null;
}

// ─── БД ───────────────────────────────────────────────────────────────────────

const COLUMNS = 'id, lang, slug, title, description, body, link_url, link_text, image_alt, image_type, (image IS NOT NULL) AS has_image, published_at, updated_at';

/**
 * @param {{ query: Function, pgAvailable?: boolean }} db — query(text, params) → { rows }
 * @param {{ autoSchema?: boolean }} [opts] — false: таблицу создаёт миграция (Gloopabot), а не код
 */
function createNewsStore(db, { autoSchema = true } = {}) {
    let schemaPromise = null;
    const available = () => db.pgAvailable !== false;

    async function ensureSchema() {
        if (!available()) return false;
        if (!autoSchema) return true;
        if (!schemaPromise) {
            schemaPromise = (async () => {
                await db.query(`
                    CREATE TABLE IF NOT EXISTS site_news (
                        id           SERIAL      PRIMARY KEY,
                        lang         TEXT        NOT NULL,
                        slug         TEXT        NOT NULL,
                        title        TEXT        NOT NULL,
                        description  TEXT        NOT NULL DEFAULT '',
                        body         TEXT        NOT NULL DEFAULT '',
                        link_url     TEXT,
                        link_text    TEXT,
                        image        BYTEA,
                        image_type   TEXT,
                        image_alt    TEXT,
                        published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                        updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                        UNIQUE (lang, slug)
                    )`);
                await db.query('CREATE INDEX IF NOT EXISTS idx_site_news_lang_published ON site_news (lang, published_at DESC)');
                return true;
            })().catch(err => { schemaPromise = null; throw err; });
        }
        return schemaPromise;
    }

    async function run(text, params) {
        await ensureSchema();
        return db.query(text, params);
    }

    return {
        ensureSchema,
        available,
        async list(lang, { limit = 100, includeFuture = false } = {}) {
            if (!available()) return [];
            const where = includeFuture ? '' : 'AND published_at <= NOW()';
            const r = await run(`SELECT ${COLUMNS} FROM site_news WHERE ($1::text IS NULL OR lang = $1) ${where}
                                 ORDER BY published_at DESC, id DESC LIMIT $2`, [lang || null, Math.min(Math.max(+limit || 1, 1), 500)]);
            return r.rows;
        },
        async getBySlug(lang, slug) {
            if (!available()) return null;
            const r = await run(`SELECT ${COLUMNS} FROM site_news WHERE lang = $1 AND slug = $2 AND published_at <= NOW()`, [lang, slug]);
            return r.rows[0] || null;
        },
        async getById(id) {
            const r = await run(`SELECT ${COLUMNS} FROM site_news WHERE id = $1`, [id]);
            return r.rows[0] || null;
        },
        async slugTaken(lang, slug, exceptId = null) {
            const r = await run('SELECT 1 FROM site_news WHERE lang = $1 AND slug = $2 AND ($3::int IS NULL OR id <> $3)', [lang, slug, exceptId]);
            return r.rows.length > 0;
        },
        async create(n) {
            const r = await run(`INSERT INTO site_news (lang, slug, title, description, body, link_url, link_text, image_alt, published_at)
                                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::timestamptz, NOW()))
                                 RETURNING ${COLUMNS}`,
            [n.lang, n.slug, n.title, n.description, n.body, n.link_url, n.link_text, n.image_alt, n.published_at || null]);
            return r.rows[0];
        },
        async update(id, n) {
            const fields = ['lang', 'slug', 'title', 'description', 'body', 'link_url', 'link_text', 'image_alt', 'published_at'].filter(k => k in n);
            if (!fields.length) return this.getById(id);
            const sets = fields.map((k, i) => `${k} = $${i + 2}${k === 'published_at' ? '::timestamptz' : ''}`);
            const r = await run(`UPDATE site_news SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING ${COLUMNS}`,
                [id, ...fields.map(k => n[k])]);
            return r.rows[0] || null;
        },
        async setImage(id, buf, type) {
            const r = await run(`UPDATE site_news SET image = $2, image_type = $3, updated_at = NOW() WHERE id = $1 RETURNING ${COLUMNS}`, [id, buf, type]);
            return r.rows[0] || null;
        },
        async getImage(id) {
            const r = await run('SELECT image, image_type, updated_at FROM site_news WHERE id = $1 AND image IS NOT NULL', [id]);
            return r.rows[0] || null;
        },
        async remove(id) {
            const r = await run('DELETE FROM site_news WHERE id = $1', [id]);
            return r.rowCount > 0;
        }
    };
}

// ─── проверка входных данных ─────────────────────────────────────────────────

/**
 * @returns {{ ok: true, value: object } | { ok: false, error: string }}
 * partial — для PUT: проверяем только присланные поля.
 */
function validateInput(input, langs, { partial = false } = {}) {
    const v = {};
    const has = k => input[k] !== undefined && input[k] !== null;
    const str = (k, max, { required = false } = {}) => {
        if (!has(k)) { if (required && !partial) throw new Error(`${k}: обязательное поле`); return; }
        const s = String(input[k]).trim();
        if (required && !s) throw new Error(`${k}: пусто`);
        if (s.length > max) throw new Error(`${k}: длиннее ${max} символов`);
        v[k] = s;
    };
    try {
        if (has('lang') || !partial) {
            const lang = String(input.lang || '').trim();
            if (!langs.includes(lang)) throw new Error(`lang: одно из ${langs.join(', ')}`);
            v.lang = lang;
        }
        str('title', LIMITS.title, { required: true });
        str('description', LIMITS.description);
        str('body', LIMITS.body);
        str('link_text', LIMITS.linkText);
        str('image_alt', LIMITS.imageAlt);
        if (has('link_url')) {
            const u = String(input.link_url).trim();
            if (u && !safeUrl(u)) throw new Error('link_url: нужен https://… или /путь/');
            if (u.length > LIMITS.url) throw new Error('link_url: слишком длинный');
            v.link_url = u || null;
        }
        if (has('slug') && String(input.slug).trim()) {
            const s = String(input.slug).trim().toLowerCase();
            if (!isValidSlug(s)) throw new Error('slug: латиница, цифры и дефисы; не shell/admin/img');
            v.slug = s;
        }
        if (has('published_at') && String(input.published_at).trim()) {
            const d = new Date(input.published_at);
            if (Number.isNaN(d.getTime())) throw new Error('published_at: не дата');
            v.published_at = d.toISOString();
        }
        if (!partial) {
            v.description = v.description ?? '';
            v.body = v.body ?? '';
            if (!v.slug) v.slug = slugify(v.title);
            if (RESERVED_SLUGS.has(v.slug)) v.slug = `${v.slug}-news`;
        }
        return { ok: true, value: v };
    } catch (e) {
        return { ok: false, error: e.message };
    }
}

// ─── страницы ─────────────────────────────────────────────────────────────────

const DEFAULT_UI = {
    ru: { listTitle: 'Новости', listDescription: 'Новости игры: обновления, события и новые гайды.', back: '← Новости', empty: 'Новостей пока нет.', more: 'Подробнее', dateLocale: 'ru-RU',
        share: 'Поделиться', copy: 'Ссылка', copied: 'Скопировано', shareNets: ['telegram', 'vk', 'whatsapp', 'x'] },
    en: { listTitle: 'News', listDescription: 'Game news: updates, events and new guides.', back: '← News', empty: 'No news yet.', more: 'Read more', dateLocale: 'en-US',
        share: 'Share', copy: 'Link', copied: 'Copied', shareNets: ['telegram', 'whatsapp', 'x', 'facebook', 'reddit'] }
};

/**
 * Кнопки «Поделиться» (22.12.2026): обычные ссылки на страницы шеринга сетей — работают без JS
 * и без сторонних скриптов (никаких виджетов и трекеров соцсетей). Плюс кнопка «Ссылка»:
 * системное меню «Поделиться» на телефоне (navigator.share), иначе копирование в буфер.
 */
const SHARE_NETS = {
    telegram: { label: 'Telegram', url: (u, t) => `https://t.me/share/url?url=${u}&text=${t}`,
        icon: 'M21.4 4.2 2.9 11.3c-1.3.5-1.2 1.2-.2 1.5l4.7 1.5 1.8 5.6c.2.6.1.9.8.9.5 0 .7-.2 1-.5l2.3-2.2 4.8 3.5c.9.5 1.5.2 1.7-.8l3.2-14.9c.3-1.3-.5-1.9-1.6-1.4zM8.6 14l9.2-5.8c.4-.3.8-.1.5.2l-7.6 6.9-.3 3.2z' },
    vk: { label: 'VK', url: (u, t) => `https://vk.com/share.php?url=${u}&title=${t}`,
        icon: 'M12.8 17.5C6.3 17.5 2.6 13 2.4 5.6h3.3c.1 5.4 2.5 7.7 4.4 8.2V5.6h3.1v4.7c1.9-.2 3.9-2.3 4.5-4.7h3.1c-.5 2.9-2.6 5-4.1 5.9 1.5.7 3.9 2.6 4.8 6h-3.4c-.7-2.3-2.6-4.1-4.9-4.3v4.3z' },
    whatsapp: { label: 'WhatsApp', url: (u, t) => `https://wa.me/?text=${t}%20${u}`,
        icon: 'M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2c-1.5 0-3-.4-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.4.1-.7.3-.2.3-.9.9-.9 2.2s.9 2.5 1 2.7c.1.2 1.8 2.8 4.4 3.9 1.6.7 2.3.8 3.1.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3z' },
    x: { label: 'X', url: (u, t) => `https://x.com/intent/post?url=${u}&text=${t}`,
        icon: 'M17.8 3h3.1l-6.7 7.6L22 21h-6.2l-4.8-6.3L5.5 21H2.4l7.2-8.2L2 3h6.3l4.4 5.8zm-1.1 16.2h1.7L7.4 4.7H5.6z' },
    facebook: { label: 'Facebook', url: u => `https://www.facebook.com/sharer/sharer.php?u=${u}`,
        icon: 'M13.5 21v-7.6h2.6l.4-3h-3V8.5c0-.9.2-1.5 1.5-1.5h1.6V4.3c-.3 0-1.2-.1-2.3-.1-2.3 0-3.9 1.4-3.9 4v2.2H7.8v3h2.6V21z' },
    reddit: { label: 'Reddit', url: (u, t) => `https://www.reddit.com/submit?url=${u}&title=${t}`,
        icon: 'M22 12.1a2.2 2.2 0 0 0-3.7-1.6 10.7 10.7 0 0 0-5.8-1.8l1-4.6 3.2.7a1.6 1.6 0 1 0 .2-1l-3.6-.8a.5.5 0 0 0-.6.4l-1.1 5.2a10.8 10.8 0 0 0-5.9 1.8A2.2 2.2 0 1 0 3.3 14a4 4 0 0 0 0 .7c0 3.6 3.9 6.4 8.7 6.4s8.7-2.9 8.7-6.4a4 4 0 0 0 0-.7 2.2 2.2 0 0 0 1.3-1.9zM7 13.7a1.6 1.6 0 1 1 1.6 1.6A1.6 1.6 0 0 1 7 13.7zm8.9 4.2a5.8 5.8 0 0 1-3.9 1.2 5.8 5.8 0 0 1-3.9-1.2.4.4 0 0 1 .6-.6 4.9 4.9 0 0 0 3.3 1 4.9 4.9 0 0 0 3.3-1 .4.4 0 1 1 .6.6zm-.4-2.6a1.6 1.6 0 1 1 1.6-1.6 1.6 1.6 0 0 1-1.6 1.6z' }
};
const LINK_ICON = 'M10.6 13.4a1 1 0 0 1 0-1.4l3-3a1 1 0 1 1 1.4 1.4l-3 3a1 1 0 0 1-1.4 0zm-1.9 5.4a4 4 0 0 1-2.8-6.8l2.1-2.1a1 1 0 1 1 1.4 1.4l-2.1 2.1a2 2 0 1 0 2.8 2.8l2.1-2.1a1 1 0 1 1 1.4 1.4l-2.1 2.1a4 4 0 0 1-2.8 1.2zm7.3-5.1a1 1 0 0 1-.7-1.7l2.1-2.1a2 2 0 1 0-2.8-2.8l-2.1 2.1a1 1 0 1 1-1.4-1.4l2.1-2.1a4 4 0 1 1 5.6 5.6l-2.1 2.1a1 1 0 0 1-.7.3z';
const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;

function shareSlot(absUrl, title, ui) {
    const u = encodeURIComponent(absUrl);
    const t = encodeURIComponent(title);
    const nets = (ui.shareNets || []).filter(k => SHARE_NETS[k]);
    if (!nets.length) return '';
    const links = nets.map(k => {
        const n = SHARE_NETS[k];
        return `<a class="share-${k}" href="${escapeHtml(n.url(u, t))}" target="_blank" rel="noopener nofollow" aria-label="${escapeHtml(`${ui.share}: ${n.label}`)}">${svg(n.icon)}<span>${n.label}</span></a>`;
    }).join('');
    const copy = `<button type="button" class="share-copy" data-url="${escapeHtml(absUrl)}" data-title="${escapeHtml(title)}" data-done="${escapeHtml(ui.copied)}">${svg(LINK_ICON)}<span>${escapeHtml(ui.copy)}</span></button>`;
    const js = '<script>document.querySelectorAll(".news-share .share-copy").forEach(function(b){b.addEventListener("click",function(){var u=b.dataset.url,l=b.querySelector("span");' +
        'if(navigator.share&&matchMedia("(pointer:coarse)").matches){navigator.share({title:b.dataset.title,url:u}).catch(function(){});return}' +
        'if(navigator.clipboard)navigator.clipboard.writeText(u).then(function(){var o=l.textContent;l.textContent=b.dataset.done;setTimeout(function(){l.textContent=o},1800)})})})</script>';
    return `<div class="news-share"><span class="news-share-label">${escapeHtml(ui.share)}</span>${links}${copy}</div>${js}`;
}

function formatDate(d, locale) {
    return new Date(d).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function imagePath(n) {
    if (!n.has_image) return null;
    const v = Math.floor(new Date(n.updated_at).getTime() / 1000).toString(36);
    return `/novosti/img/${n.id}-${v}.${IMAGE_TYPES[n.image_type] || 'jpg'}`;
}

/**
 * Подставляет новость в оболочку. Порядок важен: метки заменяем после того,
 * как убрали из оболочки её собственные canonical/og:url/og:image.
 */
function fillShell(shell, { title, description, path: pagePath, shellPath, siteUrl, image, slotHtml, jsonLd }) {
    let html = shell;
    const abs = p => new URL(p, siteUrl).href;
    html = html.split(abs(shellPath)).join(abs(pagePath));
    html = html.split(shellPath).join(pagePath);
    if (image) {
        html = html.replace(/(<meta property="og:image" content=")[^"]*(")/, `$1${escapeHtml(abs(image))}$2`)
            .replace(/<meta property="og:image:(width|height)" content="[^"]*">\s*/g, '');
    }
    html = html.split('%%NEWS_TITLE%%').join(escapeHtml(title));
    html = html.split('%%NEWS_DESC%%').join(escapeHtml(description));
    html = html.split('%%NEWS_SLOT%%').join(slotHtml);
    if (jsonLd) html = html.replace('</head>', `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script></head>`);
    return html;
}

/** heading: false — у оболочки списка свой первый экран с <h1> (listShell). */
function listSlot(items, cfg, ui, { heading = true } = {}) {
    const h1 = heading ? `<h1>${escapeHtml(ui.listTitle)}</h1>` : '';
    if (!items.length) return `${h1}<p class="news-empty">${escapeHtml(ui.empty)}</p>`;
    const cards = items.map((n, i) => {
        const url = `${cfg.base}${n.slug}/`;
        const img = imagePath(n);
        return `<li class="reveal" style="--i:${i % 3}"><a class="news-card${img ? ' has-img' : ''}" href="${url}">` +
            (img ? `<img src="${img}" alt="${escapeHtml(n.image_alt || '')}" loading="lazy" width="240" height="150">` : '') +
            `<div><time datetime="${new Date(n.published_at).toISOString().slice(0, 10)}">${formatDate(n.published_at, ui.dateLocale)}</time>` +
            `<b>${escapeHtml(n.title)}</b>${n.description ? `<span>${escapeHtml(n.description)}</span>` : ''}</div></a></li>`;
    }).join('');
    return `${h1}<ul class="news-list">${cards}</ul>`;
}

function itemSlot(n, cfg, ui, absUrl) {
    const img = imagePath(n);
    const link = n.link_url && safeUrl(n.link_url);
    return `<p class="meta crumbs news-crumbs"><a href="${cfg.base}">${escapeHtml(ui.back)}</a>` +
        `<span><time datetime="${new Date(n.published_at).toISOString().slice(0, 10)}">${formatDate(n.published_at, ui.dateLocale)}</time></span></p>` +
        (img ? `<figure class="news-cover"><img src="${img}" alt="${escapeHtml(n.image_alt || '')}" loading="eager" fetchpriority="high"></figure>` : '') +
        `<h1>${escapeHtml(n.title)}</h1>` +
        (n.description ? `<p class="lead">${escapeHtml(n.description)}</p>` : '') +
        `<div class="news-body">${renderBody(n.body)}</div>` +
        (link ? `<p class="news-more"><a class="news-link" href="${escapeHtml(link)}">${escapeHtml(n.link_text || ui.more)} →</a></p>` : '') +
        (absUrl ? shareSlot(absUrl, n.title, ui) : '');
}

function tokenOk(req, expected) {
    if (!expected) return false;
    const h = req.get('authorization') || '';
    const got = (h.startsWith('Bearer ') ? h.slice(7) : req.get('x-news-token') || '').trim();
    const a = Buffer.from(got);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Ключ IndexNow: файл <32 hex>.txt в корне сборки. */
function findIndexNowKey(distDir) {
    try {
        const f = fs.readdirSync(distDir).find(n => /^[0-9a-f]{32}\.txt$/.test(n));
        return f ? f.slice(0, 32) : null;
    } catch { return null; }
}

/**
 * @param {Object} opts
 * @param {ReturnType<typeof createNewsStore>} opts.store
 * @param {string} opts.distDir — сборка сайта (оболочки, ключ IndexNow)
 * @param {string} opts.siteUrl — https://farmfun.games
 * @param {Record<string, { base: string, shell: string, listShell?: string }>} opts.langs — { ru: { base: '/novosti/', shell: '/novosti/shell/' }, … };
 *   listShell — своя оболочка для списка (с первым экраном и <h1>), иначе список идёт в shell
 * @param {string} opts.siteName
 * @param {string} [opts.token] — по умолчанию env SITE_NEWS_TOKEN
 * @param {boolean} [opts.pingIndexNow] — по умолчанию есть env SITE_HOST (прод)
 * @param {Function} [opts.fetchImpl]
 */
function createSiteNewsRouter({ store, distDir, siteUrl, langs, siteName, ui: uiOverride = {},
    token = process.env.SITE_NEWS_TOKEN, pingIndexNow = Boolean(process.env.SITE_HOST), fetchImpl = globalThis.fetch }) {
    const router = express.Router();
    const langCodes = Object.keys(langs);
    const ui = Object.fromEntries(langCodes.map(l => [l, { ...(DEFAULT_UI[l] || DEFAULT_UI.en), ...(uiOverride[l] || {}) }]));
    const shells = {};
    const listShells = {};
    const readShell = p => {
        if (!p) return null;
        const file = path.join(distDir, p.replace(/^\/|\/$/g, ''), 'index.html');
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    };
    for (const [lang, cfg] of Object.entries(langs)) {
        shells[lang] = readShell(cfg.shell);
        listShells[lang] = readShell(cfg.listShell);
    }
    const enabled = langCodes.some(l => shells[l]);
    const indexNowKey = findIndexNowKey(distDir);
    const site = siteUrl.replace(/\/$/, '');

    function ping(urls) {
        if (!pingIndexNow || !indexNowKey || !fetchImpl || !urls.length) return;
        const host = new URL(site).host;
        fetchImpl('https://api.indexnow.org/indexnow', {
            method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ host, key: indexNowKey, keyLocation: `${site}/${indexNowKey}.txt`, urlList: urls.map(u => `${site}${u}`) })
        }).then(r => console.log(`${LOG} IndexNow ${r.status}: ${urls.join(', ')}`))
            .catch(e => console.warn(`${LOG} IndexNow не отправлен: ${e.message}`));
    }

    const sendPage = (res, html) => res.set('Cache-Control', 'public, max-age=60').type('html').send(html);

    async function listPage(lang, req, res, next) {
        const cfg = langs[lang];
        if (!shells[lang]) return next();
        try {
            const items = await store.list(lang);
            const u = ui[lang] || DEFAULT_UI.ru;
            const own = listShells[lang];
            const html = fillShell(own || shells[lang], {
                title: u.pageTitle || u.listTitle, description: u.listDescription, path: cfg.base, shellPath: own ? cfg.listShell : cfg.shell, siteUrl: site,
                slotHtml: listSlot(items, cfg, u, { heading: !own }),
                jsonLd: { '@context': 'https://schema.org', '@type': 'CollectionPage', name: u.listTitle, url: `${site}${cfg.base}`, inLanguage: lang }
            });
            sendPage(res, html);
        } catch (e) { console.error(`${LOG} список ${lang}: ${e.message}`); next(); }
    }

    async function itemPage(lang, slug, req, res, next) {
        const cfg = langs[lang];
        if (!shells[lang] || !isValidSlug(slug)) return send404(res, next);
        try {
            const n = await store.getBySlug(lang, slug);
            if (!n) return send404(res, next);
            const u = ui[lang] || DEFAULT_UI.ru;
            const img = imagePath(n);
            const pagePath = `${cfg.base}${n.slug}/`;
            const html = fillShell(shells[lang], {
                title: n.title, description: n.description || n.title, path: pagePath, shellPath: cfg.shell, siteUrl: site, image: img,
                slotHtml: itemSlot(n, cfg, u, `${site}${pagePath}`),
                jsonLd: {
                    '@context': 'https://schema.org', '@type': 'NewsArticle', headline: n.title, description: n.description || undefined,
                    datePublished: new Date(n.published_at).toISOString(), dateModified: new Date(n.updated_at).toISOString(),
                    inLanguage: lang, mainEntityOfPage: `${site}${pagePath}`, image: img ? [`${site}${img}`] : undefined,
                    author: { '@type': 'Organization', name: siteName, url: `${site}/` },
                    publisher: { '@type': 'Organization', name: siteName, url: `${site}/` }
                }
            });
            sendPage(res, html);
        } catch (e) { console.error(`${LOG} новость ${lang}/${slug}: ${e.message}`); next(); }
    }

    const notFoundPage = path.join(distDir, '404.html');
    const send404 = (res, next) => (fs.existsSync(notFoundPage) ? res.status(404).sendFile(notFoundPage) : next());
    const qs = req => { const i = req.originalUrl.indexOf('?'); return i >= 0 ? req.originalUrl.slice(i) : ''; };

    if (enabled) {
        for (const [lang, cfg] of Object.entries(langs)) {
            const base = cfg.base;                      // /novosti/
            const bare = base.replace(/\/$/, '');       // /novosti
            // Express не различает хвостовой слэш (strict: false) — проверяем путь сами
            router.get(bare, (req, res, next) => {
                if (!req.path.endsWith('/')) return res.redirect(301, base + qs(req));
                listPage(lang, req, res, next);
            });
            router.get(`${base}:slug`, (req, res, next) => {
                const s = req.params.slug;
                if (s === 'admin' || s === 'img') return next();
                if (s === 'shell' || s === 'list-shell') return send404(res, next); // оболочки — не страницы
                if (!req.path.endsWith('/')) return res.redirect(301, `${base}${s}/${qs(req)}`);
                itemPage(lang, s, req, res, next);
            });
        }

        router.get('/novosti/img/:file', async (req, res, next) => {
            const m = /^(\d+)-[0-9a-z]+\.(jpg|png|webp)$/.exec(req.params.file);
            if (!m) return next();
            try {
                const img = await store.getImage(+m[1]);
                if (!img) return next();
                res.set('Cache-Control', 'public, max-age=31536000, immutable').type(img.image_type).send(img.image);
            } catch (e) { console.error(`${LOG} картинка ${req.params.file}: ${e.message}`); next(); }
        });

        router.get('/news-sitemap.xml', async (req, res) => {
            try {
                const items = await store.list(null, { limit: 500 });
                const urls = [
                    ...Object.values(langs).map(cfg => `<url><loc>${site}${cfg.base}</loc></url>`),
                    ...items.filter(n => langs[n.lang]).map(n =>
                        `<url><loc>${site}${langs[n.lang].base}${n.slug}/</loc><lastmod>${new Date(n.updated_at).toISOString()}</lastmod></url>`)
                ];
                res.set('Cache-Control', 'public, max-age=300').type('application/xml')
                    .send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>\n`);
            } catch (e) {
                console.error(`${LOG} sitemap: ${e.message}`);
                res.status(503).type('text').send('sitemap temporarily unavailable');
            }
        });
    }

    // ─── админка и API ───
    router.get('/novosti/admin', (req, res) => {
        if (!req.path.endsWith('/')) return res.redirect(301, '/novosti/admin/');
        res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' }).type('html').send(adminPage({ siteName, langs }));
    });

    const api = express.Router();
    api.use(express.json({ limit: '200kb' })); // у приложения может не быть общего express.json (Gloopabot)
    const toPublic = n => ({
        id: n.id, lang: n.lang, slug: n.slug, title: n.title, description: n.description, body: n.body,
        link_url: n.link_url, link_text: n.link_text, image_alt: n.image_alt,
        url: langs[n.lang] ? `${langs[n.lang].base}${n.slug}/` : null, image: imagePath(n),
        published_at: n.published_at, updated_at: n.updated_at
    });
    const auth = (req, res, next) => {
        if (!token) return res.status(503).json({ error: 'SITE_NEWS_TOKEN не задан — публикация выключена' });
        if (!tokenOk(req, token)) return res.status(401).json({ error: 'нужен токен' });
        next();
    };
    const fail = (res, e, what) => {
        console.error(`${LOG} ${what}: ${e.message}`);
        res.status(500).json({ error: 'ошибка сервера' });
    };

    api.get('/', async (req, res) => {
        try {
            const lang = langCodes.includes(req.query.lang) ? req.query.lang : null;
            const items = await store.list(lang, { limit: Math.min(+req.query.limit || 10, 50) });
            res.set('Cache-Control', 'public, max-age=60').json(items.map(n => {
                const p = toPublic(n);
                delete p.body;
                return p;
            }));
        } catch (e) { fail(res, e, 'список API'); }
    });
    api.get('/all', auth, async (req, res) => {
        try { res.set('Cache-Control', 'no-store').json((await store.list(null, { limit: 500, includeFuture: true })).map(toPublic)); } catch (e) { fail(res, e, 'all'); }
    });
    api.post('/', auth, async (req, res) => {
        const v = validateInput(req.body || {}, langCodes);
        if (!v.ok) return res.status(400).json({ error: v.error });
        try {
            let { slug } = v.value;
            const explicit = req.body && req.body.slug;
            if (await store.slugTaken(v.value.lang, slug)) {
                if (explicit) return res.status(409).json({ error: `slug «${slug}» уже занят` });
                slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
            }
            const n = await store.create({ ...v.value, slug, link_url: v.value.link_url ?? null, link_text: v.value.link_text ?? null, image_alt: v.value.image_alt ?? null });
            console.log(`${LOG} опубликована #${n.id} ${n.lang}/${n.slug}`);
            ping([`${langs[n.lang].base}${n.slug}/`, langs[n.lang].base]);
            res.status(201).json(toPublic(n));
        } catch (e) { fail(res, e, 'создание'); }
    });
    api.put('/:id', auth, async (req, res) => {
        const id = +req.params.id;
        if (!Number.isInteger(id)) return res.status(400).json({ error: 'id' });
        const v = validateInput(req.body || {}, langCodes, { partial: true });
        if (!v.ok) return res.status(400).json({ error: v.error });
        try {
            const cur = await store.getById(id);
            if (!cur) return res.status(404).json({ error: 'нет такой новости' });
            const lang = v.value.lang || cur.lang;
            if (v.value.slug && await store.slugTaken(lang, v.value.slug, id)) return res.status(409).json({ error: `slug «${v.value.slug}» уже занят` });
            const n = await store.update(id, v.value);
            ping([`${langs[n.lang].base}${n.slug}/`]);
            res.json(toPublic(n));
        } catch (e) { fail(res, e, 'изменение'); }
    });
    api.put('/:id/image', auth, express.raw({ type: () => true, limit: MAX_IMAGE_BYTES }), async (req, res) => {
        const id = +req.params.id;
        if (!Number.isInteger(id)) return res.status(400).json({ error: 'id' });
        const type = sniffImage(req.body);
        if (!type) return res.status(415).json({ error: 'нужна картинка JPEG, PNG или WebP' });
        try {
            const n = await store.setImage(id, req.body, type);
            if (!n) return res.status(404).json({ error: 'нет такой новости' });
            ping([`${langs[n.lang].base}${n.slug}/`]);
            res.json(toPublic(n));
        } catch (e) { fail(res, e, 'картинка'); }
    });
    api.delete('/:id', auth, async (req, res) => {
        const id = +req.params.id;
        if (!Number.isInteger(id)) return res.status(400).json({ error: 'id' });
        try { (await store.remove(id)) ? res.json({ ok: true }) : res.status(404).json({ error: 'нет такой новости' }); } catch (e) { fail(res, e, 'удаление'); }
    });
    // Слишком большая картинка: express.raw бросает 413 — отвечаем JSON, а не HTML-страницей
    api.use((err, req, res, next) => {
        if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'картинка больше 3 МБ' });
        next(err);
    });
    router.use('/api/site-news', api);

    return { router, enabled, langs: langCodes, writable: Boolean(token) };
}

// ─── мини-админка ─────────────────────────────────────────────────────────────

function adminPage({ siteName, langs }) {
    const langOptions = Object.keys(langs).map(l => `<option value="${l}">${l}</option>`).join('');
    return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>Новости — ${escapeHtml(siteName)}</title>
<style>
body{font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f5f5f0;color:#1d2616}
main{max-width:760px;margin:0 auto;padding:20px 16px 60px}h1{font-size:22px}h2{font-size:17px;margin-top:28px}
label{display:block;margin:12px 0 4px;font-weight:600}input,textarea,select{width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #ccd;border-radius:8px;font:inherit;background:#fff}
textarea{min-height:200px}.row{display:flex;gap:12px}.row>div{flex:1}small{color:#667}
button{padding:9px 16px;border:0;border-radius:8px;background:#2e8b2e;color:#fff;font:inherit;font-weight:600;cursor:pointer;margin-top:14px}
button.sec{background:#e4e4dc;color:#222}button.del{background:#c43c3c}#msg{margin-top:12px;font-weight:600}
ul{list-style:none;padding:0}li{background:#fff;border:1px solid #e2e2d8;border-radius:10px;padding:10px 12px;margin:8px 0;display:flex;gap:10px;align-items:center}
li img{width:72px;height:48px;object-fit:cover;border-radius:6px}li div{flex:1;min-width:0}li b{display:block}li button{margin:0 0 0 6px;padding:6px 10px}
</style></head><body><main>
<h1>Новости — ${escapeHtml(siteName)}</h1>
<label for="token">Токен публикации</label><input id="token" type="password" autocomplete="off" placeholder="SITE_NEWS_TOKEN">
<small>Хранится только в этом браузере.</small>
<h2 id="formTitle">Новая новость</h2>
<form id="f">
<input type="hidden" id="newsId">
<div class="row"><div><label for="lang">Язык</label><select id="lang">${langOptions}</select></div>
<div><label for="published_at">Дата публикации</label><input id="published_at" type="datetime-local"><small>Пусто — сейчас</small></div></div>
<label for="title">Заголовок*</label><input id="title" maxlength="${LIMITS.title}" required>
<label for="slug">Адрес (slug)</label><input id="slug" maxlength="${LIMITS.slug}" placeholder="из заголовка автоматически"><small>Латиница, цифры, дефисы. После публикации лучше не менять.</small>
<label for="description">Описание (сниппет в поиске, до ${LIMITS.description})</label><textarea id="description" maxlength="${LIMITS.description}" style="min-height:70px"></textarea>
<label for="body">Текст</label><textarea id="body" maxlength="${LIMITS.body}"></textarea>
<small>Пустая строка — новый абзац; «## » — подзаголовок; «- » — пункт списка; **жирный**; [текст](https://… или /путь/).</small>
<div class="row"><div><label for="link_url">Ссылка «Подробнее»</label><input id="link_url" placeholder="/gaid/shahta/"></div>
<div><label for="link_text">Текст ссылки</label><input id="link_text" maxlength="${LIMITS.linkText}"></div></div>
<label for="image">Картинка (JPEG/PNG/WebP, до 3 МБ)</label><input id="image" type="file" accept="image/jpeg,image/png,image/webp">
<label for="image_alt">Описание картинки (alt)</label><input id="image_alt" maxlength="${LIMITS.imageAlt}">
<button type="submit" id="save">Опубликовать</button> <button type="button" class="sec" id="clearForm">Очистить</button>
</form><div id="msg"></div>
<h2>Опубликовано</h2><ul id="list"></ul>
</main><script>
(function(){
var $=function(id){return document.getElementById(id)};var tok=$('token');tok.value=localStorage.getItem('newsToken')||'';
tok.addEventListener('change',function(){localStorage.setItem('newsToken',tok.value.trim());load()});
var fields=['lang','title','slug','description','body','link_url','link_text','image_alt'];
function hdr(x){var h={'Authorization':'Bearer '+tok.value.trim()};if(x)h['Content-Type']=x;return h}
function msg(t,bad){$('msg').textContent=t;$('msg').style.color=bad?'#c43c3c':'#2e8b2e'}
function esc(s){var d=document.createElement('div');d.textContent=s==null?'':s;return d.innerHTML}
function api(method,url,body,type){return fetch(url,{method:method,headers:hdr(type),body:body}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||r.status);return j})})}
function reset(){$('f').reset();$('newsId').value='';$('formTitle').textContent='Новая новость';$('save').textContent='Опубликовать'}
function load(){if(!tok.value.trim())return;api('GET','/api/site-news/all').then(function(items){
$('list').innerHTML=items.map(function(n){return '<li>'+(n.image?'<img src="'+n.image+'" alt="">':'')+'<div><b>'+esc(n.title)+'</b><small>'+n.lang+' · '+new Date(n.published_at).toLocaleString()+' · <a href="'+n.url+'" target="_blank">'+n.url+'</a></small></div><button class="sec" data-e="'+n.id+'">Изменить</button><button class="del" data-d="'+n.id+'">Удалить</button></li>'}).join('')||'<small>Пока пусто</small>';
window.__news=items}).catch(function(e){msg('Список: '+e.message,true)})}
$('list').addEventListener('click',function(ev){var e=ev.target.getAttribute('data-e'),d=ev.target.getAttribute('data-d');
if(d&&confirm('Удалить новость?'))api('DELETE','/api/site-news/'+d).then(function(){msg('Удалено');load()}).catch(function(x){msg(x.message,true)});
if(e){var n=(window.__news||[]).filter(function(x){return String(x.id)===e})[0];if(!n)return;$('newsId').value=n.id;fields.forEach(function(k){$(k).value=n[k]||''});
var dt=new Date(n.published_at);$('published_at').value=new Date(dt.getTime()-dt.getTimezoneOffset()*60000).toISOString().slice(0,16);
$('formTitle').textContent='Изменить #'+n.id;$('save').textContent='Сохранить';window.scrollTo(0,0)}});
$('clearForm').addEventListener('click',reset);
$('f').addEventListener('submit',function(ev){ev.preventDefault();var data={};fields.forEach(function(k){data[k]=$(k).value});
if($('published_at').value)data.published_at=new Date($('published_at').value).toISOString();var id=$('newsId').value;var file=$('image').files[0];
if(file&&file.size>3*1024*1024)return msg('Картинка больше 3 МБ',true);msg('Сохраняю…');
api(id?'PUT':'POST','/api/site-news'+(id?'/'+id:''),JSON.stringify(data),'application/json').then(function(n){
return file?api('PUT','/api/site-news/'+n.id+'/image',file,file.type).then(function(){return n}):n}).then(function(n){
msg('Готово: '+n.url);reset();load()}).catch(function(e){msg(e.message,true)})});
load()})();
</script></body></html>`;
}

module.exports = {
    shareSlot,
    createNewsStore, createSiteNewsRouter, renderBody, renderInline, slugify, isValidSlug, sniffImage,
    validateInput, fillShell, escapeHtml, safeUrl, imagePath, tokenOk, LIMITS
};
