-- Характеры второй волны (GDD §3.5.7): смена характера раз в сутки; род, не пускающий певцов
-- (Менестрель); когда игроку последний раз пришла «Весточка от слайма».
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS temperament_changed_at TIMESTAMPTZ;
ALTER TABLE houses ADD COLUMN IF NOT EXISTS no_singers BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS autoplay_news_at TIMESTAMPTZ;
