-- Слой 9a: страны, титулы, налог; мировой аукцион земли и слаймов
-- (GDD §3.8.2–3.8.4, §7.1.1; техдизайн слоя 9, §2–§2a).

-- Вассалитет: господин рода и ставка налога (её задаёт господин, 0–20 %).
ALTER TABLE houses
  ADD COLUMN IF NOT EXISTS liege_house_id INT REFERENCES houses(id),
  ADD COLUMN IF NOT EXISTS tax_rate SMALLINT NOT NULL DEFAULT 0;

-- Присяга (вассал просит) и приглашение в страну (господин зовёт) — до ответа второй стороны.
CREATE TABLE IF NOT EXISTS realm_invites (
  id            BIGSERIAL PRIMARY KEY,
  vassal_house_id INT NOT NULL REFERENCES houses(id),
  liege_house_id  INT NOT NULL REFERENCES houses(id),
  kind          TEXT NOT NULL,           -- oath (вассал просит) | invite (господин зовёт)
  status        TEXT NOT NULL DEFAULT 'pending',   -- pending | accepted | declined
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Титулы — производные от контроля земли, пересчитываются при смене владения.
CREATE TABLE IF NOT EXISTS titles (
  kind     TEXT NOT NULL,                -- county (район) | duchy (регион) | kingdom (биом)
  unit_id  INT NOT NULL,
  house_id INT NOT NULL REFERENCES houses(id),
  since    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, unit_id)
);

-- Мировой аукцион: лот — территория или слайм; цена — в днях вдохновения.
-- Лучшая ставка лежит в эскроу: items (container_type 'auction_bid', container_id = лот).
CREATE TABLE IF NOT EXISTS auction_lots (
  id              BIGSERIAL PRIMARY KEY,
  kind            TEXT NOT NULL,         -- territory | slime
  territory_id    INT REFERENCES territories(id),
  slime_id        INT REFERENCES slimes(id),
  seller_house_id INT NOT NULL REFERENCES houses(id),
  start_days      INT NOT NULL CHECK (start_days > 0),
  buyout_days     INT,
  best_days       INT,
  best_house_id   INT REFERENCES houses(id),
  ends_at         TIMESTAMPTZ NOT NULL,
  status          TEXT NOT NULL DEFAULT 'open',    -- open | sold | unsold | cancelled
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at       TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS auction_open_idx ON auction_lots (status) WHERE status = 'open';
