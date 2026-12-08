-- Слить одинаковые стопки, разделившиеся при переносе (склад, обмен, ящик квеста): тот же
-- контейнер, вид, качество, класс и мастер; без прочности и особых свойств, не надето.
-- Дальше перенос сливает сам (trades.moveItem). Промежуточный «transit» не трогаем.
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
