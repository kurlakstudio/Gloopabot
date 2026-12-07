-- Слой 7a: земля и стройка (GDD §3.8.1, §3.9; техдизайн слоя 7, §3–§4).

ALTER TABLE territories
  ADD COLUMN IF NOT EXISTS owner_house_id INT REFERENCES houses(id),
  ADD COLUMN IF NOT EXISTS access TEXT NOT NULL DEFAULT 'open',   -- open | toll | closed
  ADD COLUMN IF NOT EXISTS toll_coin TEXT,                        -- coin_tin | coin_copper | coin_bronze
  ADD COLUMN IF NOT EXISTS toll_amount INT,
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS territories_owner_idx ON territories (owner_house_id);

-- Постройки и стройплощадки. used — сколько ресурсов уже вложено строителями (документ стройки,
-- читается целиком). Снесённое, но не вложенное, — строки items (container_type 'site').
CREATE TABLE IF NOT EXISTS buildings (
  id           BIGSERIAL PRIMARY KEY,
  territory_id INT NOT NULL REFERENCES territories(id),
  q            INT NOT NULL,
  r            INT NOT NULL,
  kind         TEXT NOT NULL,
  house_id     INT NOT NULL REFERENCES houses(id),
  status       TEXT NOT NULL DEFAULT 'site',   -- site | active | neglected | ruined | abandoned | cancelled
  used         JSONB NOT NULL DEFAULT '{}'::jsonb,
  durability   INT,
  level        INT NOT NULL DEFAULT 1,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);
-- Одна клетка — одна постройка (кроме разрушенных и отменённых).
CREATE UNIQUE INDEX IF NOT EXISTS buildings_cell_uq ON buildings (q, r) WHERE status NOT IN ('ruined', 'cancelled');
CREATE INDEX IF NOT EXISTS buildings_territory_idx ON buildings (territory_id);

-- Кто что снёс на стройку: возврат, если стройку отменили или землю занял другой род.
CREATE TABLE IF NOT EXISTS site_contributions (
  building_id BIGINT NOT NULL REFERENCES buildings(id),
  slime_id    INT NOT NULL REFERENCES slimes(id),
  type_key    TEXT NOT NULL,
  quantity    INT NOT NULL,
  PRIMARY KEY (building_id, slime_id, type_key)
);
