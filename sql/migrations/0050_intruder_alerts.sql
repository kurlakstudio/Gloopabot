-- Чужие у твоих построек (GDD §6.3.3, 2026-12-15): когда роду последний раз сообщили, что к его
-- усадьбе, складу рода или шалашу идёт этот чужой слайм. Не чаще раза в час на пару.
CREATE TABLE IF NOT EXISTS intruder_alerts (
  slime_id INT NOT NULL REFERENCES slimes(id) ON DELETE CASCADE,
  house_id INT NOT NULL REFERENCES houses(id) ON DELETE CASCADE,
  sent_at  TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (slime_id, house_id)
);
