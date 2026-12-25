-- Что склад не принимает (GDD §4.4.2, пожелание игроков 2026-12-25 P5): ключи предметов; пусто — принимает всё.
ALTER TABLE buildings ADD COLUMN IF NOT EXISTS refused TEXT[] NOT NULL DEFAULT '{}';
