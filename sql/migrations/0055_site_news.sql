-- Новости лендинга afkslime.com без деплоя (src/services/siteNews.js, farm-seo 22.12.2026).
-- Картинка хранится в строке (BYTEA): сайт отдаёт её по /novosti/img/<id>-<версия>.<ext>.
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
);
CREATE INDEX IF NOT EXISTS idx_site_news_lang_published ON site_news (lang, published_at DESC);
