-- Слой 7c: рынки (GDD §6.1; техдизайн слоя 7, §7). Товар лота — items (container_type 'lot', id лота).

CREATE TABLE IF NOT EXISTS market_lots (
  id              BIGSERIAL PRIMARY KEY,
  market_id       BIGINT NOT NULL REFERENCES buildings(id),
  seller_house_id INT NOT NULL REFERENCES houses(id),
  seller_slime_id INT NOT NULL REFERENCES slimes(id),
  type_key        TEXT NOT NULL,
  coin            TEXT NOT NULL,          -- металл цены
  price           INT NOT NULL CHECK (price > 0),   -- за штуку
  afk             BOOLEAN NOT NULL DEFAULT false,   -- выставлен в АФК (продажи не идут в освоение)
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ NOT NULL,
  closed_at       TIMESTAMPTZ                       -- продан целиком или снят продавцом
);
CREATE INDEX IF NOT EXISTS market_lots_open_idx ON market_lots (market_id) WHERE closed_at IS NULL;

-- Выручка рода на рынке: забрать можно, только стоя на рынке.
CREATE TABLE IF NOT EXISTS market_accounts (
  market_id BIGINT NOT NULL REFERENCES buildings(id),
  house_id  INT NOT NULL REFERENCES houses(id),
  coin      TEXT NOT NULL,
  amount    INT NOT NULL DEFAULT 0 CHECK (amount >= 0),
  PRIMARY KEY (market_id, house_id, coin)
);
