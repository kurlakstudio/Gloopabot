-- Базовая таблица игроков. Игровые поля появятся после утверждения GDD.
CREATE TABLE IF NOT EXISTS users (
  user_id        BIGINT PRIMARY KEY,
  username       TEXT,
  first_name     TEXT,
  language       TEXT NOT NULL DEFAULT 'ru',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Пишется только реальной активностью игрока, никогда миграциями (см. CLAUDE.md).
  last_active_at TIMESTAMPTZ
);
