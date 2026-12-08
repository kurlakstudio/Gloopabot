-- Имя метки «Идти к…», которое дал игрок (GDD §15.5). NULL — имя по клетке (территория · ландшафт).
ALTER TABLE slime_waypoints ADD COLUMN IF NOT EXISTS name TEXT;
