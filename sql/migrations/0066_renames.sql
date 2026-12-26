-- Платные переименования (GDD §4.2): счётчик имён слайма и рода — первое бесплатно.
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS renames INT NOT NULL DEFAULT 0;
ALTER TABLE houses ADD COLUMN IF NOT EXISTS renames INT NOT NULL DEFAULT 0;
-- Род рождается без имени: у кого имя уже есть — бесплатное использовано. У слаймов этого не узнать — всем с нуля.
UPDATE houses SET renames = 1 WHERE name IS NOT NULL;

-- Владение, переименованное держателем титула (GDD §3.8.3): имя игрока — в name_ru/name_en,
-- данное миром — в base_name_* (NULL — не переименовывали).
ALTER TABLE territories ADD COLUMN IF NOT EXISTS base_name_ru TEXT, ADD COLUMN IF NOT EXISTS base_name_en TEXT;
ALTER TABLE districts ADD COLUMN IF NOT EXISTS base_name_ru TEXT, ADD COLUMN IF NOT EXISTS base_name_en TEXT;
ALTER TABLE regions ADD COLUMN IF NOT EXISTS base_name_ru TEXT, ADD COLUMN IF NOT EXISTS base_name_en TEXT;
ALTER TABLE biomes ADD COLUMN IF NOT EXISTS base_name_ru TEXT, ADD COLUMN IF NOT EXISTS base_name_en TEXT;
