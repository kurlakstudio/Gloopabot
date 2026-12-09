-- Самоиграйка и характер (GDD §3.5.7): слайм с вдохновением без АФК, час ничем не занятый,
-- живёт сам по характеру. last_busy_at — когда слайм последний раз менял занятие (или с ним
-- что-то сделали вручную); autoplay_since — с какого момента идёт самоиграйка (NULL — нет);
-- autoplay_state — откуда начал (радиус прогулок) и когда следующий шаг-прогулка.
ALTER TABLE slimes
  ADD COLUMN IF NOT EXISTS temperament TEXT NOT NULL DEFAULT 'glutton',
  ADD COLUMN IF NOT EXISTS last_busy_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS autoplay_since TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS autoplay_state JSONB;
