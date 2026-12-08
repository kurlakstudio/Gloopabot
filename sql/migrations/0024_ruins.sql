-- Слой 9d-2: руины-данжи (GDD §3.9.5; техдизайн слоя 9, §5.5).
-- Когда постройка стала заброшенной (земля ничья): через 7 дней — данж со стражем руин.
-- Страж — строка raid_bosses с resource = 'ruins' (общее здоровье, урон в raid_damage).

ALTER TABLE buildings ADD COLUMN IF NOT EXISTS abandoned_at TIMESTAMPTZ;
UPDATE buildings SET abandoned_at = now() WHERE status = 'abandoned' AND abandoned_at IS NULL;
