-- Работа и наём (GDD §3.14): должность в постройке и заявки на неё.
-- jobs — одна должность на постройку (§3.14.1): вид, требования, оклад; slime_id NULL — вакансия
--   открыта. day_started_at / day_minutes / absences / debt — норма, прогулы и долг оклада (смены, слой 2).
-- job_applications — заявки слаймов; у слайма одна живая заявка (pending), живёт 24 ч.
CREATE TABLE IF NOT EXISTS jobs (
  id              BIGSERIAL PRIMARY KEY,
  building_id     BIGINT NOT NULL UNIQUE REFERENCES buildings(id),
  house_id        INT NOT NULL REFERENCES houses(id),
  post            TEXT NOT NULL,
  min_practice    INT NOT NULL DEFAULT 0,
  salary_coin     TEXT NOT NULL DEFAULT 'coin_copper',
  salary_amount   INT NOT NULL DEFAULT 0,
  slime_id        BIGINT UNIQUE REFERENCES slimes(id),
  hired_at        TIMESTAMPTZ,
  day_started_at  TIMESTAMPTZ,
  day_minutes     NUMERIC NOT NULL DEFAULT 0,
  absences        INT NOT NULL DEFAULT 0,
  debt            INT NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS job_applications (
  id          BIGSERIAL PRIMARY KEY,
  job_id      BIGINT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  slime_id    BIGINT NOT NULL REFERENCES slimes(id),
  status      TEXT NOT NULL DEFAULT 'pending',   -- pending | accepted | rejected | expired | withdrawn
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS job_applications_one_pending ON job_applications (slime_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS job_applications_job ON job_applications (job_id) WHERE status = 'pending';
