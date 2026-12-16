-- Стопки без подписи мастера и класса (GDD §3.13.3; баг «не стакается», решение владельца 2026-12-16).
-- Подпись мастера и класс — только у поштучных вещей (с прочностью). У еды и материалов их больше
-- нет: снимаем и сливаем одинаковые по виду и качеству стопки в одном контейнере.
-- Не трогаем: снаряжение (durability), книги и прочие вещи с особыми свойствами (attrs),
-- надетое, промежуточный «transit».
UPDATE items SET rarity = 1, maker_slime_id = NULL, maker_name = NULL
 WHERE durability IS NULL AND attrs = '{}'::jsonb AND equipped_slot IS NULL
   AND (rarity <> 1 OR maker_slime_id IS NOT NULL OR maker_name IS NOT NULL);

WITH g AS (
  SELECT min(id) AS keep, sum(quantity) AS total, array_agg(id) AS ids
    FROM items
   WHERE durability IS NULL AND attrs = '{}'::jsonb AND equipped_slot IS NULL AND container_type <> 'transit'
   GROUP BY container_type, container_id, type_key, quality, rarity, maker_slime_id
  HAVING count(*) > 1
), upd AS (
  UPDATE items i SET quantity = g.total FROM g WHERE i.id = g.keep RETURNING i.id
)
DELETE FROM items i USING g WHERE i.id = ANY(g.ids) AND i.id <> g.keep;
