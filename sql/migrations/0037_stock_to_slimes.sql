-- Запас рода — только для вдохновения и монет (GDD §3.13.2): ресурсы и прочие вещи, попавшие туда
-- раньше (награда рейда без склада рода), невидимы и недоступны. Перекладываем их выбранному
-- слайму игрока (нет выбранного — первому слайму рода) — в сумку, сверх лимита (перегруз).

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
   AND i.type_key NOT LIKE 'inspiration%' AND i.type_key NOT LIKE 'coin_%';

-- Слить с такими же стопками в сумке (как в 0028).
WITH g AS (
  SELECT min(id) AS keep, sum(quantity) AS total, array_agg(id) AS ids
    FROM items
   WHERE durability IS NULL AND attrs = '{}'::jsonb AND equipped_slot IS NULL AND container_type = 'slime'
   GROUP BY container_type, container_id, type_key, quality, rarity, maker_slime_id
  HAVING count(*) > 1
), upd AS (
  UPDATE items i SET quantity = g.total FROM g WHERE i.id = g.keep RETURNING i.id
)
DELETE FROM items i USING g WHERE i.id = ANY(g.ids) AND i.id <> g.keep;
