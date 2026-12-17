-- Источник игрока (GDD §12.1, решение владельца 2026-12-17): откуда пришёл новый игрок.
-- Пишется один раз — при создании рода из /start с параметром ссылки (t.me/Gloopabot?start=site_<страница>).
-- Старые игроки и пришедшие без параметра — NULL. last_active_at не трогаем.
ALTER TABLE users ADD COLUMN IF NOT EXISTS acq_source TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS acq_slug TEXT;
CREATE INDEX IF NOT EXISTS users_acq_source_idx ON users (acq_source) WHERE acq_source IS NOT NULL;
