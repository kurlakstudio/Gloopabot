-- Мощёные дороги (GDD §3.9.10): ребро между соседними клетками (концы — в постоянном порядке, sim/roads.js).
-- house_id — род, который содержит дорогу; broken — разрушена или не оплачена, чинится.
CREATE TABLE IF NOT EXISTS roads (
  id         BIGSERIAL PRIMARY KEY,
  aq         INT NOT NULL,
  ar         INT NOT NULL,
  bq         INT NOT NULL,
  br         INT NOT NULL,
  house_id   INT NOT NULL REFERENCES houses(id),
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'broken')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (aq, ar, bq, br)
);
CREATE INDEX IF NOT EXISTS roads_b_idx ON roads (bq, br);
CREATE INDEX IF NOT EXISTS roads_house_idx ON roads (house_id);
