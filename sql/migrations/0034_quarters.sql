-- Кварталы (GDD §3.9.6): постройки внутри клетки ратуши. quarter_of — ратуша, в квартале которой
-- стоит постройка (те же q, r); у обычных построек — NULL.
ALTER TABLE buildings ADD COLUMN IF NOT EXISTS quarter_of BIGINT REFERENCES buildings(id);
CREATE INDEX IF NOT EXISTS buildings_quarter_idx ON buildings (quarter_of) WHERE quarter_of IS NOT NULL;
