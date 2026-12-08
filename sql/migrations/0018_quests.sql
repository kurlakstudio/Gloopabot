-- Слой 8b: квесты и доска объявлений (GDD §6.5; техдизайн слоя 8, §3).
-- Награда в эскроу — items (container_type 'quest', id квеста); сданное и возвращённое —
-- в ящике заказчика при доске: items (container_type 'board_box', container_id = квест).

CREATE TABLE IF NOT EXISTS quests (
  id             BIGSERIAL PRIMARY KEY,
  board_id       BIGINT NOT NULL REFERENCES buildings(id),
  giver_house_id INT NOT NULL REFERENCES houses(id),
  giver_slime_id INT NOT NULL REFERENCES slimes(id),
  template       TEXT NOT NULL,          -- deliver | gather | hunt | craft
  params         JSONB NOT NULL,         -- { item | monster, n, quality? }
  reward_coin    TEXT NOT NULL,
  reward_amount  INT NOT NULL CHECK (reward_amount > 0),   -- за одно выполнение
  repeat_left    INT NOT NULL DEFAULT 1, -- сколько выполнений осталось
  status         TEXT NOT NULL DEFAULT 'open',  -- open | taken | done | expired | cancelled
  taker_slime_id INT REFERENCES slimes(id),
  taken_at       TIMESTAMPTZ,
  deadline       TIMESTAMPTZ NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quests_board_idx ON quests (board_id) WHERE status IN ('open', 'taken');
CREATE INDEX IF NOT EXISTS quests_taker_idx ON quests (taker_slime_id) WHERE status = 'taken';

-- Освоенные квесты: первое выполнение вручную открывает этот квест для АФК.
CREATE TABLE IF NOT EXISTS quest_mastery (
  slime_id  INT NOT NULL REFERENCES slimes(id),
  quest_id  BIGINT NOT NULL REFERENCES quests(id),
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (slime_id, quest_id)
);
