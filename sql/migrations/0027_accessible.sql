-- Режим для незрячих (GDD §8.4): картинки заменяются текстом. accessible_offered — бот один раз
-- предложил режим при первом /start.
ALTER TABLE users ADD COLUMN IF NOT EXISTS accessible BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS accessible_offered BOOLEAN NOT NULL DEFAULT false;
