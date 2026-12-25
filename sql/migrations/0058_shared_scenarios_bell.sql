-- Общие сценарии рода (GDD §3.5.10): слаймам раздаются копиями. Шаги и уточнения читаются целиком.
CREATE TABLE IF NOT EXISTS house_scenarios (
  id         SERIAL PRIMARY KEY,
  house_id   INTEGER NOT NULL REFERENCES houses(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  steps      JSONB NOT NULL,
  refine     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (house_id, name)
);
-- Колокол (GDD §3.5.11): когда род звонил; куда зовут слайма, до какого срока, до когда ждёт на месте.
ALTER TABLE houses ADD COLUMN IF NOT EXISTS bell_rung_at TIMESTAMPTZ;
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS bell_q INTEGER;
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS bell_r INTEGER;
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS bell_until TIMESTAMPTZ;
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS bell_wait_until TIMESTAMPTZ;
-- Плата за указ (GDD §3.15.1): до когда оплачен. Действующие указы платят первую поддержку через сутки.
ALTER TABLE houses ADD COLUMN IF NOT EXISTS decree_paid_until TIMESTAMPTZ;
UPDATE houses SET decree_paid_until = now() + interval '24 hours' WHERE decree_kind IS NOT NULL AND decree_paid_until IS NULL;
INSERT INTO scheduled_events (type, due_at, payload)
SELECT 'decree.upkeep', decree_paid_until, jsonb_build_object('houseId', id) FROM houses WHERE decree_kind IS NOT NULL;
