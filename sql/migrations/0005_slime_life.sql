-- Слой 2a: потребности слайма, навыки, предметы (техдизайн слоя 2, §3–§6, §10).

-- Потребности — документ одного слайма (GDD §13.4.2).
ALTER TABLE slimes
  ADD COLUMN IF NOT EXISTS hp           NUMERIC NOT NULL DEFAULT 50,
  ADD COLUMN IF NOT EXISTS stamina      NUMERIC NOT NULL DEFAULT 50,
  ADD COLUMN IF NOT EXISTS stamina_at   TIMESTAMPTZ NOT NULL DEFAULT now(), -- момент, к которому stamina актуальна
  ADD COLUMN IF NOT EXISTS fatigue      NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS food_slots   JSONB NOT NULL DEFAULT '[]'::jsonb,  -- [{food, eaten_at}]
  ADD COLUMN IF NOT EXISTS state        TEXT NOT NULL DEFAULT 'alive',       -- alive | dead
  ADD COLUMN IF NOT EXISTS revive_at    TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS slime_skills (
  slime_id         INT NOT NULL REFERENCES slimes(id),
  skill            TEXT NOT NULL,
  practice         NUMERIC NOT NULL DEFAULT 0,
  manual_successes INT NOT NULL DEFAULT 0,
  mastered_at      TIMESTAMPTZ,
  last_used_at     TIMESTAMPTZ,
  PRIMARY KEY (slime_id, skill)
);

-- Предметы: каждый экземпляр (или стопка одинаковых) — строка; где лежит — container_*.
CREATE TABLE IF NOT EXISTS items (
  id             BIGSERIAL PRIMARY KEY,
  type_key       TEXT NOT NULL,
  quantity       INT NOT NULL DEFAULT 1 CHECK (quantity > 0),
  quality        SMALLINT NOT NULL DEFAULT 3,   -- 1 очень плохое … 5 очень хорошее
  rarity         SMALLINT NOT NULL DEFAULT 1,   -- 1 обычный … 5 легендарный
  durability     NUMERIC,                       -- NULL — у предмета нет прочности
  maker_slime_id INT REFERENCES slimes(id),
  maker_name     TEXT,
  container_type TEXT NOT NULL,                 -- slime (инвентарь); дальше: house_storage, market_lot…
  container_id   BIGINT NOT NULL,
  equipped_slot  TEXT,
  attrs          JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS items_container_idx ON items (container_type, container_id);
