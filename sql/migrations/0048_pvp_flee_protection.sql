-- Защита после бегства (GDD §6.3.1, 2026-12-12): слайм, сбежавший из ПК-боя, до fled_until
-- не может ни напасть, ни быть атакован.
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS fled_until TIMESTAMPTZ;
