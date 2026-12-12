-- Оловянной руды в Междуречье нет (GDD §15, 2026-12-12): она появится в другом биоме.
-- Как с монетами в 0033: накопленная оловянная руда становится медной 1:1 — в сумках, на
-- складах, в лотах, на стройках, в квестах, сценариях АФК и идущих занятиях. Запас олова на
-- территориях убран, живые рудные големы олова уходят (бой с ним кончается «рейд окончен»).

-- Запас рода — одна стопка вида (items_house_stock_uq): олово доливается в уже лежащую медь.
WITH t AS (
  SELECT container_id, sum(quantity) AS n FROM items
   WHERE container_type = 'house_stock' AND type_key = 'tin_ore' GROUP BY container_id
), add AS (
  UPDATE items c SET quantity = c.quantity + t.n FROM t
   WHERE c.container_type = 'house_stock' AND c.container_id = t.container_id AND c.type_key = 'copper_ore'
  RETURNING c.container_id
)
DELETE FROM items i USING add
 WHERE i.container_type = 'house_stock' AND i.container_id = add.container_id AND i.type_key = 'tin_ore';

UPDATE items SET type_key = 'copper_ore' WHERE type_key = 'tin_ore';

-- Слить разделившиеся стопки (как в 0033).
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

-- Кто что снёс на стройку: сложить в медь.
INSERT INTO site_contributions (building_id, slime_id, type_key, quantity)
SELECT building_id, slime_id, 'copper_ore', sum(quantity)
  FROM site_contributions WHERE type_key = 'tin_ore'
 GROUP BY building_id, slime_id
ON CONFLICT (building_id, slime_id, type_key) DO UPDATE SET quantity = site_contributions.quantity + EXCLUDED.quantity;
DELETE FROM site_contributions WHERE type_key = 'tin_ore';

UPDATE market_lots SET type_key = 'copper_ore' WHERE type_key = 'tin_ore';
UPDATE quests SET params = replace(params::text, '"tin_ore"', '"copper_ore"')::jsonb
 WHERE params::text LIKE '%"tin_ore"%';

-- Сценарии АФК и идущие занятия (сбор олова — станет сбором меди).
UPDATE slimes SET behavior = replace(behavior::text, '"tin_ore"', '"copper_ore"')::jsonb
 WHERE behavior::text LIKE '%"tin_ore"%';
UPDATE slimes SET activity = replace(activity::text, '"tin_ore"', '"copper_ore"')::jsonb
 WHERE activity IS NOT NULL AND activity::text LIKE '%"tin_ore"%';

UPDATE raid_bosses SET defeated_at = now() WHERE resource = 'tin_ore' AND defeated_at IS NULL;
DELETE FROM territory_reserves WHERE resource = 'tin_ore';
