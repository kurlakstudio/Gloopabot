-- Пока в игре только медные монеты (GDD §4.1): оловянные и бронзовые становятся медными
-- 1:1 — в сумках, на складах, в лотах, квестах, пошлинах, счетах рынков и сценариях АФК.
-- Чеканки нет: идущая чеканка просто кончается без монет (activityService).

UPDATE items SET type_key = 'coin_copper' WHERE type_key IN ('coin_tin', 'coin_bronze');

-- Слить разделившиеся стопки (как в 0028).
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

UPDATE territories SET toll_coin = 'coin_copper' WHERE toll_coin IN ('coin_tin', 'coin_bronze');
UPDATE market_lots SET coin = 'coin_copper' WHERE coin IN ('coin_tin', 'coin_bronze');
UPDATE quests SET reward_coin = 'coin_copper' WHERE reward_coin IN ('coin_tin', 'coin_bronze');

-- Счета рынков: сложить по меди.
INSERT INTO market_accounts (market_id, house_id, coin, amount)
SELECT market_id, house_id, 'coin_copper', sum(amount)
  FROM market_accounts WHERE coin IN ('coin_tin', 'coin_bronze')
 GROUP BY market_id, house_id
ON CONFLICT (market_id, house_id, coin) DO UPDATE SET amount = market_accounts.amount + EXCLUDED.amount;
DELETE FROM market_accounts WHERE coin IN ('coin_tin', 'coin_bronze');

-- Сценарии АФК: монета в шагах «продать»/«взять» и т. п.
UPDATE slimes SET behavior = replace(replace(behavior::text, '"coin_tin"', '"coin_copper"'), '"coin_bronze"', '"coin_copper"')::jsonb
 WHERE behavior::text LIKE '%coin_tin%' OR behavior::text LIKE '%coin_bronze%';
