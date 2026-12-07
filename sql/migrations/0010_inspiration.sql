-- Слой 5: вдохновение (GDD §7.1, §3.2; техдизайн слоя 5).
-- Предметы вдохновения — строки items в контейнере 'house_stock' (запас рода, container_id = houses.id).

ALTER TABLE slimes
  ADD COLUMN IF NOT EXISTS inspired_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS inspiration_source TEXT,          -- trial | item
  ADD COLUMN IF NOT EXISTS auto_renew BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_used_at TIMESTAMPTZ;

-- История активаций: аналитика, порог нового слайма, поддержка.
CREATE TABLE IF NOT EXISTS inspiration_activations (
  id         BIGSERIAL PRIMARY KEY,
  slime_id   INT NOT NULL REFERENCES slimes(id),
  user_id    BIGINT NOT NULL,
  source     TEXT NOT NULL,              -- trial | item | auto
  type_key   TEXT,                       -- вид предмета (для trial — NULL)
  starts_at  TIMESTAMPTZ NOT NULL,
  ends_at    TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inspiration_activations_slime_idx ON inspiration_activations (slime_id);

-- Каждый платёж Telegram Stars (CLAUDE.md: каждая трата Stars логируется).
CREATE TABLE IF NOT EXISTS payments (
  id                 BIGSERIAL PRIMARY KEY,
  user_id            BIGINT NOT NULL,
  product            TEXT NOT NULL,      -- type_key товара
  quantity           INT NOT NULL,
  amount             INT NOT NULL,       -- в Stars
  currency           TEXT NOT NULL,
  telegram_charge_id TEXT NOT NULL UNIQUE,  -- повторный апдейт об оплате ничего не выдаёт
  status             TEXT NOT NULL DEFAULT 'paid',  -- paid | refunded
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  refunded_at        TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS payments_user_idx ON payments (user_id);

-- Одна стопка каждого вида на запас рода.
CREATE UNIQUE INDEX IF NOT EXISTS items_house_stock_uq ON items (container_id, type_key)
  WHERE container_type = 'house_stock';

-- Пробное вдохновение у уже созданных родов: первому слайму, 7 дней от рождения
-- (как работала заглушка слоя 3). Не трогает last_active_at.
UPDATE slimes s SET inspired_until = s.created_at + interval '7 days', inspiration_source = 'trial'
 WHERE s.inspired_until IS NULL
   AND s.id = (SELECT min(id) FROM slimes WHERE house_id = s.house_id);
UPDATE users u SET trial_used_at = h.created_at
  FROM houses h WHERE h.user_id = u.user_id AND u.trial_used_at IS NULL;
