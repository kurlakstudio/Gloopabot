-- Метки «Идти к…» — общие для рода (GDD §15.5): house_id; slime_id — кто поставил (может исчезнуть).
ALTER TABLE slime_waypoints ADD COLUMN IF NOT EXISTS house_id INT REFERENCES houses(id);
UPDATE slime_waypoints w SET house_id = s.house_id FROM slimes s WHERE s.id = w.slime_id AND w.house_id IS NULL;
-- Одна и та же клетка у двух слаймов рода — оставить первую метку (с именем, если есть).
DELETE FROM slime_waypoints w USING slime_waypoints o
 WHERE w.house_id = o.house_id AND w.q = o.q AND w.r = o.r AND w.id <> o.id
   AND (w.name IS NULL AND o.name IS NOT NULL OR (w.name IS NULL) = (o.name IS NULL) AND w.id > o.id);
DELETE FROM slime_waypoints WHERE house_id IS NULL;
ALTER TABLE slime_waypoints ALTER COLUMN house_id SET NOT NULL;
ALTER TABLE slime_waypoints DROP CONSTRAINT IF EXISTS slime_waypoints_slime_id_q_r_key;
CREATE UNIQUE INDEX IF NOT EXISTS slime_waypoints_house_cell_uq ON slime_waypoints (house_id, q, r);
ALTER TABLE slime_waypoints ALTER COLUMN slime_id DROP NOT NULL;
ALTER TABLE slime_waypoints DROP CONSTRAINT IF EXISTS slime_waypoints_slime_id_fkey;
ALTER TABLE slime_waypoints ADD CONSTRAINT slime_waypoints_slime_id_fkey FOREIGN KEY (slime_id) REFERENCES slimes(id) ON DELETE SET NULL;
