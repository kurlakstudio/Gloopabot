-- Платные названия построек (GDD §3.9.8, §4.2): счётчик названий — первое бесплатно.
ALTER TABLE buildings ADD COLUMN IF NOT EXISTS renames INT NOT NULL DEFAULT 0;
-- У постройки уже есть название — бесплатное использовано.
UPDATE buildings SET renames = 1 WHERE name IS NOT NULL;
