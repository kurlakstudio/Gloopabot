-- Заказ хозяина ремесленнику (GDD §3.14.3): рецепт и сколько ещё сделать (0 — заказа нет).
ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS order_recipe TEXT,
  ADD COLUMN IF NOT EXISTS order_left INT NOT NULL DEFAULT 0;
