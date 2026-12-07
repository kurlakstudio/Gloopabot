-- Слой 6a: запасы ресурсов, истощение, рейд-боссы (GDD §3.6.1; техдизайн слоя 6, §2).

-- Запас — строка на (территория, ресурс): меняется при каждой добыче многими слаймами,
-- поэтому не JSONB territories.reserves (он не использовался и удаляется).
CREATE TABLE IF NOT EXISTS territory_reserves (
  territory_id INT NOT NULL REFERENCES territories(id),
  resource     TEXT NOT NULL,
  amount       INT NOT NULL CHECK (amount >= 0),
  max          INT NOT NULL CHECK (max > 0),
  depleted_at  TIMESTAMPTZ,
  PRIMARY KEY (territory_id, resource)
);

ALTER TABLE territories DROP COLUMN IF EXISTS reserves;

CREATE TABLE IF NOT EXISTS raid_bosses (
  id           BIGSERIAL PRIMARY KEY,
  territory_id INT NOT NULL REFERENCES territories(id),
  resource     TEXT NOT NULL,
  boss_key     TEXT NOT NULL,
  hp           INT NOT NULL CHECK (hp >= 0),
  max_hp       INT NOT NULL,
  spawned_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  defeated_at  TIMESTAMPTZ
);
-- Один живой босс на истощённый ресурс территории.
CREATE UNIQUE INDEX IF NOT EXISTS raid_bosses_alive_uq ON raid_bosses (territory_id, resource) WHERE defeated_at IS NULL;

CREATE TABLE IF NOT EXISTS raid_damage (
  boss_id  BIGINT NOT NULL REFERENCES raid_bosses(id),
  slime_id INT NOT NULL REFERENCES slimes(id),
  damage   INT NOT NULL DEFAULT 0,
  PRIMARY KEY (boss_id, slime_id)
);
