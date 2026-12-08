-- Слой 8a: книги и теория (GDD §5.1.2, §5.3; техдизайн слоя 8, §2).

-- Теория — сколько вех навыка открыто прочитанными книгами (первая веха — без книги).
ALTER TABLE slime_skills ADD COLUMN IF NOT EXISTS theory INT NOT NULL DEFAULT 0;

-- Перки слайма (первый — «Грамотность»; полная система перков — позже).
CREATE TABLE IF NOT EXISTS slime_perks (
  slime_id INT NOT NULL REFERENCES slimes(id),
  perk     TEXT NOT NULL,
  taken_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (slime_id, perk)
);
