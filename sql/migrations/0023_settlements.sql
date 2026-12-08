-- Слой 9d-1: поселения (GDD §3.9.6; техдизайн слоя 9, §5).
-- Размер и показатели поселения — в buildings.state ратуши (level, filth, disease, crime).
-- Улучшение ратуши — стройплощадка на её же клетке (upgrade_of = ратуша): клетка остаётся занятой
-- одной постройкой, поэтому уникальность клетки — без улучшений.

ALTER TABLE buildings ADD COLUMN IF NOT EXISTS upgrade_of BIGINT REFERENCES buildings(id);
DROP INDEX IF EXISTS buildings_cell_uq;
CREATE UNIQUE INDEX IF NOT EXISTS buildings_cell_main_uq ON buildings (q, r)
  WHERE status NOT IN ('ruined', 'cancelled') AND upgrade_of IS NULL;

-- Отдых в убежище поселения сильнее (бонус запоминается при пробуждении); болезнь жителя.
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS rest_bonus NUMERIC;
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS sick_until TIMESTAMPTZ;
