-- Расторжение союза (GDD §3.8.5, решение владельца 2026-12-25): союз кончается в ending_at; NULL — действует бессрочно.
ALTER TABLE alliances ADD COLUMN IF NOT EXISTS ending_at TIMESTAMPTZ;
