-- Значок слайма (GDD §8.3): эмодзи, которое игрок выбирает, чтобы различать своих слаймов
-- (по образцу вип-значка Farm-tg). NULL — без значка.
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS emoji TEXT;
