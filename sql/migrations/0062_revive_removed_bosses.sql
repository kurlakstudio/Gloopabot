-- Баг игрока 2026-12-26: «/admin_raid_boss off» снимал рейд-боссов, но истощённый запас оставался нулевым —
-- босса нет, новый не проснётся, ресурс не вернуть (GDD §3.6.1). Возвращаем снятых (здоровье осталось > 0)
-- там, где запас всё ещё истощён и живого босса нет. Побеждённых в бою (здоровье 0) не трогаем.
UPDATE raid_bosses b SET defeated_at = NULL
 WHERE b.hp > 0 AND b.defeated_at IS NOT NULL
   AND b.id = (SELECT max(l.id) FROM raid_bosses l WHERE l.territory_id = b.territory_id AND l.resource = b.resource)
   AND EXISTS (SELECT 1 FROM territory_reserves r
                WHERE r.territory_id = b.territory_id AND r.resource = b.resource AND r.amount = 0);
