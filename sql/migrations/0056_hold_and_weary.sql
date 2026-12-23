-- «⚓ Стоять здесь» (GDD §3.5.9): слайм сам не уходит с клетки.
-- weary_at — когда игроку написали «выбился из сил» (GDD §3.5.8); сон обнуляет.
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS hold BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS weary_at TIMESTAMPTZ;
