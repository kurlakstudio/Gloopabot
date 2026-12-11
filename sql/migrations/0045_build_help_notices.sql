-- Помощь чужому роду на стройке (GDD §3.9.2): когда хозяину последний раз сообщили
-- «тебе помог …» — не чаще раза в CONSTRUCTION.helpNotifyHours на пару стройка + помощник.
-- kind: step (строил) | delivered (сдал материалы).
CREATE TABLE IF NOT EXISTS build_help_notices (
  building_id     BIGINT NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
  helper_slime_id INTEGER NOT NULL REFERENCES slimes(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL,
  notified_at     TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (building_id, helper_slime_id, kind)
);
