-- Слой 4: сводки, настройки уведомлений, лента мира (техдизайн слоя 4, §7).

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS timezone_offset       SMALLINT,          -- минуты от UTC; NULL — по языку
  ADD COLUMN IF NOT EXISTS notification_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS last_digest_at        TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS digest_state          JSONB NOT NULL DEFAULT '{}'::jsonb; -- снимок навыков, недавние шаблоны

-- «Первым на сервере» (лента мира): каждое достижение — один раз.
CREATE TABLE IF NOT EXISTS world_firsts (
  key        TEXT PRIMARY KEY,
  slime_id   INT REFERENCES slimes(id),
  at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS journal_created_idx ON journal_entries (created_at);
