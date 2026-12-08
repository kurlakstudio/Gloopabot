-- Слой 9c: наука страны (GDD §3.10; техдизайн слоя 9, §4).
-- Знания и очки хранятся у правителя страны (ruler_house_id); цель библиотеки — buildings.state.target.

CREATE TABLE IF NOT EXISTS realm_knowledge (
  ruler_house_id     INT NOT NULL REFERENCES houses(id),
  knowledge          TEXT NOT NULL,
  opened_by_house_id INT REFERENCES houses(id),     -- какой род открыл (уносит копию при мятеже)
  at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ruler_house_id, knowledge)
);

CREATE TABLE IF NOT EXISTS realm_research (
  ruler_house_id INT NOT NULL REFERENCES houses(id),
  knowledge      TEXT NOT NULL,
  points         INT NOT NULL DEFAULT 0,
  PRIMARY KEY (ruler_house_id, knowledge)
);
