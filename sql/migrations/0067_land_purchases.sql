-- Выкуп ничьих земель держателем замка, цитадели или дворца (GDD §3.9.3a): одна покупка рода в день (по МСК).
-- hold_until — до какого времени на купленной земле надо построить усадьбу (как territories.hold_until).
CREATE TABLE IF NOT EXISTS land_purchases (
  id           BIGSERIAL PRIMARY KEY,
  house_id     INT NOT NULL REFERENCES houses(id) ON DELETE CASCADE,
  territory_id INT NOT NULL REFERENCES territories(id) ON DELETE CASCADE,
  day          DATE NOT NULL,
  coin         TEXT NOT NULL,
  price        INT NOT NULL,
  hold_until   TIMESTAMPTZ NOT NULL,
  bought_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (house_id, day)
);
CREATE INDEX IF NOT EXISTS land_purchases_territory_idx ON land_purchases (territory_id, house_id);
