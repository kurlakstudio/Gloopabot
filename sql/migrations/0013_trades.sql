-- Слой 6b: прямой обмен (GDD §6.1; техдизайн слоя 6, §6).
-- Вещи сделки лежат у системы (эскроу): строки items с container_type 'trade_a' / 'trade_b',
-- container_id = trades.id. Сторона a — кто предложил обмен.

CREATE TABLE IF NOT EXISTS trades (
  id          BIGSERIAL PRIMARY KEY,
  a_slime_id  INT NOT NULL REFERENCES slimes(id),
  b_slime_id  INT NOT NULL REFERENCES slimes(id),
  remote      BOOLEAN NOT NULL DEFAULT false,   -- на расстоянии: только вдохновение
  status      TEXT NOT NULL DEFAULT 'open',     -- open | done | cancelled | expired
  a_ok        BOOLEAN NOT NULL DEFAULT false,
  b_ok        BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS trades_open_a_idx ON trades (a_slime_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS trades_open_b_idx ON trades (b_slime_id) WHERE status = 'open';
