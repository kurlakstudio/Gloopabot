-- Одна «основная» постройка на клетке: кварталы ратуши (quarter_of, GDD §3.9.6) и шалаш
-- (клетку не занимает, §3.9.4) в это правило больше не входят.
DROP INDEX IF EXISTS buildings_cell_main_uq;
CREATE UNIQUE INDEX IF NOT EXISTS buildings_cell_main_uq ON buildings (q, r)
  WHERE status NOT IN ('ruined', 'cancelled') AND upgrade_of IS NULL AND quarter_of IS NULL AND kind <> 'hut';
