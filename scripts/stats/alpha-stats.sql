-- Сводка альфа-теста. ТОЛЬКО ЧТЕНИЕ: SELECT, без изменений.
-- Запуск: heroku pg:psql -a <app> -f scripts/stats/alpha-stats.sql
-- Результат — одна таблица «раздел | показатель | значение»; её удобно скопировать целиком.
WITH
  u AS (SELECT * FROM users),
  s AS (SELECT * FROM slimes),
  stats AS (
    -- Игроки
    SELECT 1 AS ord, 'Игроки' AS section, 'всего' AS metric, count(*)::text AS value FROM u
    UNION ALL SELECT 2, 'Игроки', 'новых за 24 ч', count(*)::text FROM u WHERE created_at > now() - interval '24 hours'
    UNION ALL SELECT 3, 'Игроки', 'активны за 1 ч', count(*)::text FROM u WHERE last_active_at > now() - interval '1 hour'
    UNION ALL SELECT 4, 'Игроки', 'активны за 24 ч (DAU)', count(*)::text FROM u WHERE last_active_at > now() - interval '24 hours'
    UNION ALL SELECT 5, 'Игроки', 'родов с записями в журнале за 24 ч (вкл. АФК)', count(DISTINCT house_id)::text
      FROM journal_entries WHERE created_at > now() - interval '24 hours'
    UNION ALL SELECT 5, 'Игроки', 'активны за 7 дней', count(*)::text FROM u WHERE last_active_at > now() - interval '7 days'
    UNION ALL SELECT 6, 'Игроки', 'пришли и ушли (<10 мин активности)', count(*)::text FROM u
      WHERE last_active_at IS NULL OR last_active_at < created_at + interval '10 minutes'
    UNION ALL SELECT 7, 'Игроки', 'язык', string_agg(l, ', ') FROM (
      SELECT coalesce(language, '?') || ': ' || count(*) AS l FROM u GROUP BY language ORDER BY count(*) DESC) x
    UNION ALL SELECT 8, 'Игроки', 'режим для незрячих', count(*)::text FROM u WHERE accessible
    UNION ALL SELECT 9, 'Игроки', 'первый / последний вход', min(created_at)::text || ' / ' || max(created_at)::text FROM u
    UNION ALL SELECT 10, 'Игроки', 'регистрации по дням', string_agg(d, ', ') FROM (
      SELECT to_char(created_at::date, 'MM-DD') || ': ' || count(*) AS d FROM u
      GROUP BY created_at::date ORDER BY created_at::date) x

    -- Слаймы
    UNION ALL SELECT 20, 'Слаймы', 'всего', count(*)::text FROM s
    UNION ALL SELECT 21, 'Слаймы', 'по состоянию', string_agg(v, ', ') FROM (
      SELECT coalesce(state, '?') || ': ' || count(*) AS v FROM s GROUP BY state ORDER BY count(*) DESC) x
    UNION ALL SELECT 22, 'Слаймы', 'в АФК', count(*)::text FROM s WHERE afk
    UNION ALL SELECT 23, 'Слаймы', 'вдохновлены сейчас', count(*)::text FROM s WHERE inspired_until > now()
    UNION ALL SELECT 24, 'Слаймы', 'в самоиграйке', count(*)::text FROM s WHERE autoplay_since IS NOT NULL
    UNION ALL SELECT 25, 'Слаймы', 'слаймов на род (среднее / макс)', round(avg(n), 2)::text || ' / ' || max(n) FROM (
      SELECT count(*) AS n FROM s GROUP BY house_id) x
    UNION ALL SELECT 26, 'Слаймы', 'вне стартовой зоны', count(*)::text FROM s
      JOIN cells c ON c.q = s.q AND c.r = s.r JOIN territories t ON t.id = c.territory_id
      WHERE NOT t.is_starter_zone
    UNION ALL SELECT 27, 'Слаймы', 'занятия сейчас (топ-10)', string_agg(v, ', ') FROM (
      SELECT coalesce(activity->>'type', 'idle') || ': ' || count(*) AS v FROM s
      GROUP BY activity->>'type' ORDER BY count(*) DESC LIMIT 10) x

    -- Прогрессия
    UNION ALL SELECT 40, 'Навыки', 'освоено навыков (всего)', count(*)::text FROM slime_skills WHERE mastered_at IS NOT NULL
    UNION ALL SELECT 41, 'Навыки', 'топ навыков по суммарной практике', string_agg(v, ', ') FROM (
      SELECT skill || ': ' || round(sum(practice)) AS v FROM slime_skills
      GROUP BY skill ORDER BY sum(practice) DESC LIMIT 10) x
    UNION ALL SELECT 42, 'Навыки', 'макс. практика у слайма', (
      SELECT skill || ' ' || round(practice) FROM slime_skills ORDER BY practice DESC LIMIT 1)

    -- Путь новичка (GDD §9.2): сколько игроков закрыло каждый шаг (из users.tutorial)
    UNION ALL SELECT 45, 'Путь новичка', 'шаги: закрыли (из новых игроков)', coalesce(string_agg(v, ', '), '—') FROM (
      SELECT s || ': ' || count(*) FILTER (WHERE tutorial->'steps' ? s) AS v, ord FROM u
        CROSS JOIN unnest(ARRAY['name','gather','eat','master','scenario','inspiration','afk','digest']) WITH ORDINALITY AS t(s, ord)
       WHERE NOT coalesce((tutorial->>'legacy')::boolean, false) GROUP BY s, ord ORDER BY ord) x
    UNION ALL SELECT 46, 'Путь новичка', 'пропустили / получили подсказку самоиграйки',
      count(*) FILTER (WHERE tutorial->>'skipped' IS NOT NULL AND NOT coalesce((tutorial->>'legacy')::boolean, false)) || ' / ' || count(*) FILTER (WHERE tutorial->'hints' ? 'autoplay') FROM u

    -- Журнал (что игроки реально делают)
    UNION ALL SELECT 50, 'Журнал', 'записей всего', count(*)::text FROM journal_entries
    UNION ALL SELECT 51, 'Журнал', 'записей за 24 ч', count(*)::text FROM journal_entries WHERE created_at > now() - interval '24 hours'
    UNION ALL SELECT 52, 'Журнал', 'топ-15 событий', string_agg(v, ', ') FROM (
      SELECT type || ': ' || count(*) AS v FROM journal_entries
      GROUP BY type ORDER BY count(*) DESC LIMIT 15) x

    -- Экономика
    UNION ALL SELECT 60, 'Экономика', 'медных монет у всех', coalesce(sum(quantity), 0)::text FROM items WHERE type_key = 'coin_copper'
    UNION ALL SELECT 61, 'Экономика', 'топ-15 ресурсов у игроков', string_agg(v, ', ') FROM (
      SELECT type_key || ': ' || sum(quantity) AS v FROM items
      GROUP BY type_key ORDER BY sum(quantity) DESC LIMIT 15) x
    UNION ALL SELECT 62, 'Экономика', 'лотов на рынке (открыто / всего)',
      count(*) FILTER (WHERE closed_at IS NULL) || ' / ' || count(*) FROM market_lots
    UNION ALL SELECT 63, 'Экономика', 'обменов (по статусу)', coalesce(string_agg(v, ', '), '0') FROM (
      SELECT status || ': ' || count(*) AS v FROM trades GROUP BY status) x
    UNION ALL SELECT 64, 'Экономика', 'платежей Stars', count(*)::text || ' на ' || coalesce(sum(amount), 0) || ' ⭐' FROM payments
      WHERE refunded_at IS NULL

    -- Земля и стройка
    UNION ALL SELECT 70, 'Земля', 'постройки по виду и статусу', coalesce(string_agg(v, ', '), '0') FROM (
      SELECT kind || '/' || status || ': ' || count(*) AS v FROM buildings
      GROUP BY kind, status ORDER BY count(*) DESC) x
    UNION ALL SELECT 71, 'Земля', 'территорий во владении', count(*)::text FROM territories WHERE owner_house_id IS NOT NULL
    UNION ALL SELECT 72, 'Земля', 'стран с названием', count(*)::text FROM houses WHERE realm_name IS NOT NULL
    UNION ALL SELECT 73, 'Земля', 'вассалов', count(*)::text FROM houses WHERE liege_house_id IS NOT NULL
    UNION ALL SELECT 74, 'Земля', 'помощь чужим стройкам (уведомлений)', count(*)::text FROM build_help_notices

    -- Социалка и бои
    UNION ALL SELECT 80, 'Социалка', 'ПК-боёв (по исходу)', coalesce(string_agg(v, ', '), '0') FROM (
      SELECT coalesce(outcome, status) || ': ' || count(*) AS v FROM pvp_fights GROUP BY coalesce(outcome, status)) x
    UNION ALL SELECT 81, 'Социалка', 'квестов (по статусу)', coalesce(string_agg(v, ', '), '0') FROM (
      SELECT status || ': ' || count(*) AS v FROM quests GROUP BY status) x
    UNION ALL SELECT 82, 'Социалка', 'групп', count(*)::text FROM parties

    -- Техника
    UNION ALL SELECT 90, 'Техника', 'outbox по статусу', string_agg(v, ', ') FROM (
      SELECT status || ': ' || count(*) AS v FROM outbox GROUP BY status ORDER BY count(*) DESC) x
    UNION ALL SELECT 91, 'Техника', 'outbox ошибок за 24 ч', count(*)::text FROM outbox
      WHERE status NOT IN ('sent', 'pending') AND created_at > now() - interval '24 hours'
    UNION ALL SELECT 92, 'Техника', 'запланированных событий (ждут)', count(*)::text FROM scheduled_events WHERE status = 'pending'
    UNION ALL SELECT 93, 'Техника', 'просроченных событий (>5 мин)', count(*)::text FROM scheduled_events
      WHERE status = 'pending' AND due_at < now() - interval '5 minutes'
  )
SELECT section AS "раздел", metric AS "показатель", value AS "значение" FROM stats ORDER BY ord;
