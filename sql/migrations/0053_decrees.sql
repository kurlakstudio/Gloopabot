-- Указы правителя (GDD §3.15, 2026-12-18): действующий указ — поля рода (единственный владелец,
-- читается целиком); «🙉 Вне указов» — поле слайма.
ALTER TABLE houses ADD COLUMN IF NOT EXISTS decree_kind TEXT;             -- build | food | materials | rally; NULL — указа нет
ALTER TABLE houses ADD COLUMN IF NOT EXISTS decree_at TIMESTAMPTZ;         -- когда издан действующий
ALTER TABLE houses ADD COLUMN IF NOT EXISTS decree_changed_at TIMESTAMPTZ; -- последнее издание (перерыв между указами)
ALTER TABLE houses ADD COLUMN IF NOT EXISTS decree_q INT;                  -- место сбора (rally)
ALTER TABLE houses ADD COLUMN IF NOT EXISTS decree_r INT;
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS decree_exempt BOOLEAN NOT NULL DEFAULT false;
