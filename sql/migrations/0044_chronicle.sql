-- Летопись мира (GDD §8.2.3): id опубликованного сообщения и отметки «уже было» для того, что
-- случилось до летописи, — чтобы после выкладки не объявлять старые «первые» задним числом.

ALTER TABLE outbox ADD COLUMN IF NOT EXISTS message_id BIGINT;

-- Существующие роды — не «новые».
INSERT INTO world_firsts (key) SELECT 'house:' || id FROM houses ON CONFLICT DO NOTHING;

-- Род, у которого уже есть освоенный навык, — первое мастерство рода было.
INSERT INTO world_firsts (key)
SELECT DISTINCT 'house_mastery:' || s.house_id FROM slime_skills k JOIN slimes s ON s.id = k.slime_id WHERE k.mastered_at IS NOT NULL
ON CONFLICT DO NOTHING;

-- Вехи навыков, до которых кто-то уже дошёл.
INSERT INTO world_firsts (key)
SELECT DISTINCT 'milestone:' || k.skill || ':' || m FROM slime_skills k CROSS JOIN unnest(ARRAY[20, 50, 100, 200, 350, 500, 700, 1000]) AS m
 WHERE k.practice >= m
ON CONFLICT DO NOTHING;

-- Звери, которых уже побеждали (по журналу; молодой и взрослый — один вид).
INSERT INTO world_firsts (key)
SELECT DISTINCT 'monster:' || regexp_replace(params->>'monster', '_young$', '') FROM journal_entries
 WHERE type IN ('fight.win', 'raid.win') AND params->>'monster' IS NOT NULL
ON CONFLICT DO NOTHING;

-- Изделия, которые уже делали.
INSERT INTO world_firsts (key) SELECT DISTINCT 'craft:' || type_key FROM items WHERE maker_slime_id IS NOT NULL ON CONFLICT DO NOTHING;

-- Действующие титулы — уже объявлены.
INSERT INTO world_firsts (key) SELECT 'title:' || kind || ':' || unit_id || ':' || house_id FROM titles ON CONFLICT DO NOTHING;

-- Войны, где осада уже шла.
INSERT INTO world_firsts (key) SELECT DISTINCT 'siege:' || (params->>'war') FROM journal_entries WHERE type = 'war.siege' ON CONFLICT DO NOTHING;
