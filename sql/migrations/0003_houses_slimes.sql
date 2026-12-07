-- Роды и слаймы (GDD §3.1, §3.7). Позиция слайма — клетка (q, r).

CREATE TABLE IF NOT EXISTS houses (
  id         SERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL UNIQUE REFERENCES users(user_id),
  name       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS scheduled_events (
  id         BIGSERIAL PRIMARY KEY,
  type       TEXT NOT NULL,
  due_at     TIMESTAMPTZ NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending', -- pending | done | cancelled | failed
  payload    JSONB NOT NULL DEFAULT '{}'::jsonb,
  attempts   INT NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS scheduled_events_due_idx
  ON scheduled_events (due_at) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS slimes (
  id                SERIAL PRIMARY KEY,
  house_id          INT NOT NULL REFERENCES houses(id),
  name              TEXT NOT NULL,
  ordinal           INT NOT NULL,          -- №1, №2… (порог нового слайма, §3.2)
  q                 INT NOT NULL,
  r                 INT NOT NULL,
  -- Текущее занятие: документ одного слайма ({type, path, step, …}).
  activity          JSONB,
  activity_event_id BIGINT REFERENCES scheduled_events(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (house_id, ordinal),
  FOREIGN KEY (q, r) REFERENCES cells(q, r)
);

CREATE INDEX IF NOT EXISTS slimes_cell_idx ON slimes (q, r);

ALTER TABLE users ADD COLUMN IF NOT EXISTS selected_slime_id INT REFERENCES slimes(id);
