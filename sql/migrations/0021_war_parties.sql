-- Слой 9b: отряды и война (GDD §3.8.5, §3.12.4–3.12.6; техдизайн слоя 9, §3).

-- Отряд: до 5 слаймов (можно разных родов), командир ведёт; guard — охраняет отряд.
CREATE TABLE IF NOT EXISTS parties (
  id              BIGSERIAL PRIMARY KEY,
  leader_slime_id INT NOT NULL REFERENCES slimes(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS party_members (
  slime_id  INT PRIMARY KEY REFERENCES slimes(id),   -- слайм — не больше чем в одном отряде
  party_id  BIGINT NOT NULL REFERENCES parties(id),
  guard     BOOLEAN NOT NULL DEFAULT false,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS party_invites (
  id         BIGSERIAL PRIMARY KEY,
  party_id   BIGINT NOT NULL REFERENCES parties(id),
  slime_id   INT NOT NULL REFERENCES slimes(id),
  status     TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Союз: постоянное соглашение двух родов; в каждую войну союзник вступает добровольно.
CREATE TABLE IF NOT EXISTS alliances (
  a_house_id INT NOT NULL REFERENCES houses(id),
  b_house_id INT NOT NULL REFERENCES houses(id),
  since      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (a_house_id, b_house_id)
);

CREATE TABLE IF NOT EXISTS wars (
  id                  BIGSERIAL PRIMARY KEY,
  attacker_house_id   INT NOT NULL REFERENCES houses(id),
  defender_house_id   INT NOT NULL REFERENCES houses(id),
  casus               TEXT NOT NULL,     -- banditry | service | rebellion | title | refuse_title
  target_territory_id INT NOT NULL REFERENCES territories(id),
  status              TEXT NOT NULL DEFAULT 'active',  -- active | ended
  outcome             TEXT,              -- captured | knocked_out | peace | exhausted
  day                 INT NOT NULL DEFAULT 0,          -- сколько дней оплачено
  last_presence_at    TIMESTAMPTZ NOT NULL,            -- когда слаймы нападающего были на цели
  peace_attacker      BOOLEAN NOT NULL DEFAULT false,
  peace_defender      BOOLEAN NOT NULL DEFAULT false,
  started_at          TIMESTAMPTZ NOT NULL,
  ended_at            TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS wars_active_idx ON wars (status) WHERE status = 'active';

-- Стороны войны: главные, союзники, вассалы по военной службе.
CREATE TABLE IF NOT EXISTS war_participants (
  war_id   BIGINT NOT NULL REFERENCES wars(id),
  house_id INT NOT NULL REFERENCES houses(id),
  side     TEXT NOT NULL,    -- attacker | defender
  role     TEXT NOT NULL,    -- main | ally | vassal
  PRIMARY KEY (war_id, house_id)
);

-- Призыв в войну: вассалу (обязан — иначе повод «неуплата службы») или союзнику (добровольно).
CREATE TABLE IF NOT EXISTS war_calls (
  id       BIGSERIAL PRIMARY KEY,
  war_id   BIGINT NOT NULL REFERENCES wars(id),
  house_id INT NOT NULL REFERENCES houses(id),
  side     TEXT NOT NULL,
  kind     TEXT NOT NULL,    -- vassal | ally
  due_at   TIMESTAMPTZ NOT NULL,
  status   TEXT NOT NULL DEFAULT 'pending'   -- pending | joined | declined | refused
);

-- Захваченная земля: построить своё до hold_until, иначе ничья.
ALTER TABLE territories ADD COLUMN IF NOT EXISTS hold_until TIMESTAMPTZ;
-- Использованный повод для войны.
ALTER TABLE casus_belli ADD COLUMN IF NOT EXISTS used_at TIMESTAMPTZ;
