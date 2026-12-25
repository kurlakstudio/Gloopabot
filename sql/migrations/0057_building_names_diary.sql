-- Своё название постройки (GDD §3.9.8) — видит только род-владелец.
ALTER TABLE buildings ADD COLUMN IF NOT EXISTS name TEXT;
-- «Последние дела» слайма (GDD §8.3): последние записи журнала по слайму.
CREATE INDEX IF NOT EXISTS journal_slime_idx ON journal_entries (slime_id, id DESC);
