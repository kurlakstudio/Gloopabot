-- Бронзовый меч → медный меч, знание «Бронзовое литьё» → «Медное литьё» (GDD §3.10.3, §3.13,
-- 2026-12-12: бронзы без олова нет). Те же свойства: предметы и знания просто меняют ключ — в сумках,
-- на складах, в лотах, квестах, заказах работникам, сценариях АФК, идущих занятиях, журнале и
-- неотправленных сообщениях. Прочность и надетость мечей сохраняются.

UPDATE items SET type_key = 'copper_sword' WHERE type_key = 'bronze_sword';
UPDATE market_lots SET type_key = 'copper_sword' WHERE type_key = 'bronze_sword';
UPDATE quests SET params = replace(params::text, '"bronze_sword"', '"copper_sword"')::jsonb
 WHERE params::text LIKE '%"bronze_sword"%';
UPDATE jobs SET order_recipe = 'copper_sword' WHERE order_recipe = 'bronze_sword';

UPDATE slimes SET behavior = replace(behavior::text, '"bronze_sword"', '"copper_sword"')::jsonb
 WHERE behavior::text LIKE '%"bronze_sword"%';
UPDATE slimes SET activity = replace(replace(activity::text, '"bronze_sword"', '"copper_sword"'), '"bronze_casting"', '"copper_casting"')::jsonb
 WHERE activity IS NOT NULL AND (activity::text LIKE '%"bronze_sword"%' OR activity::text LIKE '%"bronze_casting"%');

UPDATE journal_entries SET params = replace(replace(params::text, '"bronze_sword"', '"copper_sword"'), '"bronze_casting"', '"copper_casting"')::jsonb
 WHERE params::text LIKE '%"bronze_sword"%' OR params::text LIKE '%"bronze_casting"%';
UPDATE outbox SET payload = replace(replace(payload::text, '"bronze_sword"', '"copper_sword"'), '"bronze_casting"', '"copper_casting"')::jsonb
 WHERE status = 'pending' AND (payload::text LIKE '%"bronze_sword"%' OR payload::text LIKE '%"bronze_casting"%');

-- Летопись: «первый меч» уже был — не объявлять заново.
INSERT INTO world_firsts (key, slime_id, at)
SELECT 'craft:copper_sword', slime_id, at FROM world_firsts WHERE key = 'craft:bronze_sword'
ON CONFLICT DO NOTHING;
DELETE FROM world_firsts WHERE key = 'craft:bronze_sword';

-- Знания страны и идущие исследования.
UPDATE realm_knowledge SET knowledge = 'copper_casting' WHERE knowledge = 'bronze_casting';
UPDATE realm_research SET knowledge = 'copper_casting' WHERE knowledge = 'bronze_casting';
