-- Победы на охоте по видам с прошлого босса дичи (GDD §3.6.1): кого били чаще, тот босс и проснётся.
CREATE TABLE IF NOT EXISTS territory_kills (
  territory_id INTEGER NOT NULL REFERENCES territories(id) ON DELETE CASCADE,
  monster      TEXT NOT NULL,
  kills        INTEGER NOT NULL DEFAULT 0,
  last_at      TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (territory_id, monster)
);
