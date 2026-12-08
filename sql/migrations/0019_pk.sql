-- Слой 8c: ПК и разбой (GDD §6.3; техдизайн слоя 8, §4).

-- Бой слайма со слаймом: стороны a (напал) и b; здоровье и выносливость — на время боя.
CREATE TABLE IF NOT EXISTS pvp_fights (
  id              BIGSERIAL PRIMARY KEY,
  a_slime_id      INT NOT NULL REFERENCES slimes(id),
  b_slime_id      INT NOT NULL REFERENCES slimes(id),
  a_hp NUMERIC NOT NULL, b_hp NUMERIC NOT NULL, a_max NUMERIC NOT NULL, b_max NUMERIC NOT NULL,
  a_stamina NUMERIC NOT NULL, b_stamina NUMERIC NOT NULL,
  a_action        TEXT,                 -- выбранный ход раунда (до розыгрыша)
  b_action        TEXT,
  round           INT NOT NULL DEFAULT 1,
  last            JSONB,                -- итог прошлого раунда
  crime           BOOLEAN NOT NULL DEFAULT false,
  status          TEXT NOT NULL DEFAULT 'active',   -- active | done
  outcome         TEXT,                 -- a_won | b_won | fled | draw
  turn_event_id   BIGINT,
  started_at      TIMESTAMPTZ NOT NULL,
  ended_at        TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS pvp_active_idx ON pvp_fights (status) WHERE status = 'active';

-- Метка «преступник»: нападение там, где владелец запретил ПК.
CREATE TABLE IF NOT EXISTS outlaws (
  slime_id INT PRIMARY KEY REFERENCES slimes(id),
  until    TIMESTAMPTZ NOT NULL
);

-- Повод для войны (сами войны — слой 9): за разбой у жертвы против рода разбойника.
CREATE TABLE IF NOT EXISTS casus_belli (
  id               BIGSERIAL PRIMARY KEY,
  house_id         INT NOT NULL REFERENCES houses(id),
  against_house_id INT NOT NULL REFERENCES houses(id),
  reason           TEXT NOT NULL,
  at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE territories ADD COLUMN IF NOT EXISTS pk_forbidden BOOLEAN NOT NULL DEFAULT false;
