-- Казна рода (GDD §4.4, решение владельца 2026-12-18): монета — не вещь, все монеты рода — в казне
-- (items в контейнере 'house_stock', container_id = houses.id, одна строка на вид).
-- Переносим в казну владельца монеты из сумок слаймов, складов построек, ящиков досок объявлений,
-- лотов рынка (лот «монеты» снимается) и выручку рынка (market_accounts). Эскроу квестов и обмена,
-- сданное на стройку и на восстановление — учёт, а не место: остаются, возвращаются уже в казну.

WITH moved AS (
  SELECT s.house_id, i.type_key, i.quantity, i.id FROM items i JOIN slimes s ON s.id = i.container_id
   WHERE i.container_type = 'slime' AND i.type_key LIKE 'coin\_%'
  UNION ALL
  SELECT b.house_id, i.type_key, i.quantity, i.id FROM items i JOIN buildings b ON b.id = i.container_id
   WHERE i.container_type = 'storage' AND i.type_key LIKE 'coin\_%' AND b.house_id IS NOT NULL
  UNION ALL
  SELECT q.giver_house_id, i.type_key, i.quantity, i.id FROM items i JOIN quests q ON q.id = i.container_id
   WHERE i.container_type = 'board_box' AND i.type_key LIKE 'coin\_%'
  UNION ALL
  SELECT l.seller_house_id, i.type_key, i.quantity, i.id FROM items i JOIN market_lots l ON l.id = i.container_id
   WHERE i.container_type = 'lot' AND i.type_key LIKE 'coin\_%'
),
closed_lots AS (
  UPDATE market_lots l SET closed_at = now()
   WHERE l.closed_at IS NULL AND l.type_key LIKE 'coin\_%'
  RETURNING l.id
),
dropped AS (
  DELETE FROM items i USING moved m WHERE i.id = m.id RETURNING m.house_id, m.type_key, m.quantity
),
accounts AS (
  UPDATE market_accounts SET amount = 0 WHERE amount > 0 AND coin LIKE 'coin\_%'
  RETURNING house_id, coin AS type_key, amount AS quantity
),
total AS (
  SELECT house_id, type_key, sum(quantity) AS quantity FROM (
    SELECT house_id, type_key, quantity FROM dropped
    UNION ALL
    SELECT house_id, type_key, quantity FROM accounts
  ) x WHERE house_id IS NOT NULL GROUP BY house_id, type_key
)
INSERT INTO items (type_key, quantity, container_type, container_id)
SELECT type_key, quantity, 'house_stock', house_id FROM total WHERE quantity > 0
ON CONFLICT (container_id, type_key) WHERE container_type = 'house_stock'
DO UPDATE SET quantity = items.quantity + EXCLUDED.quantity;

-- В казне — только монеты и вдохновение (GDD §4.4.1): прочее, если осталось, — выбранному слайму
-- игрока (нет выбранного — первому слайму рода) в сумку, сверх лимита (как в 0037).
WITH target AS (
  SELECT h.id AS house_id,
         COALESCE(
           (SELECT s.id FROM slimes s WHERE s.id = u.selected_slime_id AND s.house_id = h.id),
           (SELECT s.id FROM slimes s WHERE s.house_id = h.id ORDER BY s.ordinal LIMIT 1)
         ) AS slime_id
    FROM houses h LEFT JOIN users u ON u.user_id = h.user_id
)
UPDATE items i SET container_type = 'slime', container_id = t.slime_id
  FROM target t
 WHERE i.container_type = 'house_stock' AND i.container_id = t.house_id AND t.slime_id IS NOT NULL
   AND i.type_key NOT LIKE 'coin\_%' AND i.type_key NOT LIKE 'inspiration\_%';
