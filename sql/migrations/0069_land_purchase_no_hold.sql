-- Выкуп земли за титул (GDD §3.9.3a, 2027-01-02): земля своя насовсем, срока закрепления нет.
ALTER TABLE land_purchases ALTER COLUMN hold_until DROP NOT NULL;
-- Уже выкупленные земли на закреплении — свои без усадьбы.
UPDATE territories t SET hold_until = NULL
 WHERE t.hold_until IS NOT NULL
   AND EXISTS (SELECT 1 FROM land_purchases p WHERE p.territory_id = t.id AND p.house_id = t.owner_house_id AND p.hold_until = t.hold_until);
