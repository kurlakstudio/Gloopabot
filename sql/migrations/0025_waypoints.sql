-- Метки слайма в «Идти к…» (GDD §15.5): клетки, где он уже был. Строки, а не JSONB слайма —
-- список правится по одной метке.
CREATE TABLE IF NOT EXISTS slime_waypoints (
  id         BIGSERIAL PRIMARY KEY,
  slime_id   INT NOT NULL REFERENCES slimes(id) ON DELETE CASCADE,
  q          INT NOT NULL,
  r          INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (slime_id, q, r)
);
