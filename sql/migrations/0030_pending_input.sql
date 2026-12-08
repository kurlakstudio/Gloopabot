-- Что бот ждёт от игрока текстом (имя слайма, метки, число, ник…): переживает перезапуск бота.
-- { kind, data, until } — одно ожидание на игрока; новое заменяет старое.
ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_input JSONB;
