-- Слой 7b: постройки рода — убежища, склад, монетный двор, таверна, мастерские
-- (GDD §3.5.1, §3.7, §3.9.4; техдизайн слоя 7, §6).

-- Состояние постройки — документ, читается целиком: цена комнаты таверны, поле фермы.
ALTER TABLE buildings ADD COLUMN IF NOT EXISTS state JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Убежище слайма: дом рода или снятая комната таверны (paid_until — до какого времени оплачена).
CREATE TABLE IF NOT EXISTS shelters (
  slime_id    INT PRIMARY KEY REFERENCES slimes(id),
  building_id BIGINT NOT NULL REFERENCES buildings(id),
  paid_until  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS shelters_building_idx ON shelters (building_id);

-- Отдых после сна в убежище: бонус к приросту практики до rested_until.
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS rested_until TIMESTAMPTZ;
