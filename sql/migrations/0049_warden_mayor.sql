-- Добывающие постройки (GDD §3.9.4, §3.14.3; решение владельца 2026-12-14): работник ратуши
-- «смотритель» стал «мэром» (post 'mayor'), а ключник усадьбы — «смотрителем» (post 'warden',
-- навык «Управление»). Ключник таверны остаётся ключником. Порядок важен: сначала ратуша.

UPDATE jobs j SET post = 'mayor'
  FROM buildings b WHERE b.id = j.building_id AND b.kind = 'town_hall' AND j.post = 'warden';
UPDATE jobs j SET post = 'warden'
  FROM buildings b WHERE b.id = j.building_id AND b.kind = 'manor' AND j.post = 'keeper';

-- Идущие смены: должность записана в занятии.
UPDATE slimes s SET activity = jsonb_set(s.activity, '{post}', to_jsonb(j.post))
  FROM jobs j
 WHERE j.slime_id = s.id AND s.activity->>'type' = 'shift' AND s.activity->>'post' IS DISTINCT FROM j.post;

-- Записи журнала о сменах ратуши — мэр (усадьбу от таверны в журнале не отличить: ключник остаётся).
UPDATE journal_entries SET params = jsonb_set(params, '{post}', '"mayor"')
 WHERE type = 'job.worked' AND params->>'post' = 'warden';
