-- Навык и боевое действие «Защита» переименованы в «Блок» (ключ defense → block, 2026-12-08).
-- Переносим навык, тактики сценариев, текущие бои и ожидающие сообщения боя.
-- last_active_at не трогаем (CLAUDE.md).

UPDATE slime_skills SET skill = 'block' WHERE skill = 'defense';

UPDATE slimes SET behavior = replace(behavior::text, '"defense"', '"block"')::jsonb
 WHERE behavior::text LIKE '%"defense"%';
UPDATE slimes SET activity = replace(activity::text, '"defense"', '"block"')::jsonb
 WHERE activity IS NOT NULL AND activity::text LIKE '%"defense"%';
UPDATE outbox SET payload = replace(payload::text, '"defense"', '"block"')::jsonb
 WHERE status = 'pending' AND payload::text LIKE '%"defense"%';
