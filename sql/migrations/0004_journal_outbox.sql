-- Журнал рода (GDD §8.1.3) и очередь исходящих сообщений (техдизайн слоя 1, §2).

CREATE TABLE IF NOT EXISTS journal_entries (
  id         BIGSERIAL PRIMARY KEY,
  house_id   INT NOT NULL REFERENCES houses(id),
  slime_id   INT REFERENCES slimes(id),
  type       TEXT NOT NULL,
  params     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS journal_house_idx ON journal_entries (house_id, created_at);

CREATE TABLE IF NOT EXISTS outbox (
  id         BIGSERIAL PRIMARY KEY,
  chat_id    BIGINT NOT NULL,
  kind       TEXT NOT NULL,
  payload    JSONB NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending', -- pending | sent | failed
  attempts   INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS outbox_pending_idx ON outbox (created_at) WHERE status = 'pending';
