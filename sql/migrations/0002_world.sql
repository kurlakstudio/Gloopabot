-- Мир: иерархия пространства (GDD §15.1). Клетки — единая гекс-сетка с осевыми координатами.

CREATE TABLE IF NOT EXISTS biomes (
  id      SERIAL PRIMARY KEY,
  key     TEXT NOT NULL UNIQUE,
  name_ru TEXT NOT NULL,
  name_en TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS regions (
  id       SERIAL PRIMARY KEY,
  biome_id INT NOT NULL REFERENCES biomes(id),
  key      TEXT NOT NULL UNIQUE,
  name_ru  TEXT NOT NULL,
  name_en  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS districts (
  id        SERIAL PRIMARY KEY,
  region_id INT NOT NULL REFERENCES regions(id),
  key       TEXT NOT NULL UNIQUE,
  name_ru   TEXT NOT NULL,
  name_en   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS territories (
  id              SERIAL PRIMARY KEY,
  district_id     INT NOT NULL REFERENCES districts(id),
  key             TEXT NOT NULL UNIQUE,
  name_ru         TEXT NOT NULL,
  name_en         TEXT NOT NULL,
  is_starter_zone BOOLEAN NOT NULL DEFAULT FALSE,
  -- Запасы ресурсов (слой 6): документ одной территории, читается целиком (GDD §13.4.2).
  reserves        JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS cells (
  q            INT NOT NULL,
  r            INT NOT NULL,
  terrain      TEXT NOT NULL,
  -- NULL только у непроходимых клеток (река, горы, море).
  territory_id INT REFERENCES territories(id),
  PRIMARY KEY (q, r)
);

CREATE INDEX IF NOT EXISTS cells_territory_idx ON cells (territory_id);
