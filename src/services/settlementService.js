'use strict';

// Поселения (GDD §3.9.6; техдизайн слоя 9, §5). Функции работают внутри транзакции вызывающего.
// Ратуша — постройка town_hall; её state: level (размер 1–4), filth, disease, crime (0–100).

const events = require('../repositories/events');
const land = require('../repositories/land');
const realm = require('../repositories/realm');
const { BUILDINGS } = require('../constants/buildings');
const { SIZES, SIZE_TITLE, UPGRADE_KIND, SETTLEMENT } = require('../constants/settlement');

const TICK_EVENT = 'settlement.tick';
const HOUR = 60 * 60 * 1000;
const METRICS = ['filth', 'disease', 'crime'];

class SettlementError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // no_hall | not_owner | max_size | paused | need_title | taken | upgrading | not_here
    this.details = details;
  }
}

const levelOf = (hall) => Number(hall.state?.level) || 1;
const metric = (hall, key) => Number(hall.state?.[key]) || 0;

/** Ратуша территории (действующая или в запустении; без строек улучшения). */
async function hallOf(db, territoryId, { forUpdate = false } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM buildings WHERE territory_id = $1 AND kind = 'town_hall' AND upgrade_of IS NULL
       AND status IN ('active', 'neglected') ORDER BY id LIMIT 1${forUpdate ? ' FOR UPDATE' : ''}`,
    [territoryId]
  );
  return rows[0] || null;
}

/** Единицы карты территории: район, регион, биом. */
async function unitsOf(db, territoryId) {
  const { rows: [u] } = await db.query(
    `SELECT t.district_id, d.region_id, r.biome_id FROM territories t
       JOIN districts d ON d.id = t.district_id JOIN regions r ON r.id = d.region_id WHERE t.id = $1`,
    [territoryId]
  );
  return { county: u.district_id, duchy: u.region_id, kingdom: u.biome_id };
}

/** Роды страны рода houseId (поддерево правителя). */
async function countryOf(db, houseId) {
  const chain = await realm.liegeChain(db, houseId);
  const ruler = chain.length ? chain[chain.length - 1].id : houseId;
  const all = await db.query('SELECT id, liege_house_id FROM houses').then((r) => r.rows);
  return realm.subtrees(all).get(ruler) || new Set([ruler]);
}

/** Наибольший размер, разрешённый титулами страны владельца ратуши. */
async function allowedLevel(db, hall) {
  const units = await unitsOf(db, hall.territory_id);
  const country = [...(await countryOf(db, hall.house_id))];
  let allowed = 1;
  for (const level of [2, 3, 4]) {
    const kind = SIZE_TITLE[level];
    const { rows } = await db.query('SELECT 1 FROM titles WHERE kind = $1 AND unit_id = $2 AND house_id = ANY($3::int[])', [kind, units[kind], country]);
    if (!rows.length) break;
    allowed = level;
  }
  return allowed;
}

/**
 * Поселение территории: ратуша, уровень, действующий размер L (0 — не поселение или ратуша в
 * запустении — бонусов нет).
 * @returns {{ hall, level, size, allowed }|null}
 */
async function settlementOf(db, territoryId) {
  const hall = await hallOf(db, territoryId);
  if (!hall) return null;
  const level = levelOf(hall);
  const allowed = await allowedLevel(db, hall);
  return { hall, level, allowed, size: hall.status === 'active' ? Math.min(level, allowed) : 0 };
}

/** Действующий размер поселения территории (0 — нет). */
async function sizeOf(db, territoryId) {
  return (await settlementOf(db, territoryId))?.size || 0;
}

/** Болезни поселения территории не меньше порога — отдыха в его убежищах нет. */
async function sickHere(db, territoryId) {
  const s = await settlementOf(db, territoryId);
  return Boolean(s && metric(s.hall, 'disease') >= SETTLEMENT.problemThreshold);
}

/** Бонус отдыха после сна в убежище постройки (null — отдыха нет). */
async function restBonus(db, shelterBuilding, base) {
  if (await sickHere(db, shelterBuilding.territory_id)) return null;
  return base + SETTLEMENT.bonus.rest * (await sizeOf(db, shelterBuilding.territory_id));
}

/** Заложить улучшение ратуши (владелец, стоя на её клетке). */
async function startUpgrade(db, slime, hallId) {
  const hall = await land.getBuilding(db, hallId, { forUpdate: true });
  if (!hall || hall.kind !== 'town_hall' || hall.upgrade_of || hall.status !== 'active') throw new SettlementError('no_hall');
  if (hall.house_id !== slime.house_id) throw new SettlementError('not_owner');
  if (hall.q !== slime.q || hall.r !== slime.r) throw new SettlementError('not_here');
  const next = levelOf(hall) + 1;
  if (!UPGRADE_KIND[next]) throw new SettlementError('max_size');
  // Улучшения ратуши пока не закладываются (GDD §3.9.4, 2026-12-14); начатые достраиваются.
  if (BUILDINGS[UPGRADE_KIND[next]]?.disabled) throw new SettlementError('paused');
  const { rows: busy } = await db.query("SELECT 1 FROM buildings WHERE upgrade_of = $1 AND status = 'site'", [hall.id]);
  if (busy.length) throw new SettlementError('upgrading');
  if ((await allowedLevel(db, hall)) < next) throw new SettlementError('need_title', { title: SIZE_TITLE[next] });
  // Одно поселение этого размера (или больше) на единицу — включая идущие улучшения.
  const kind = SIZE_TITLE[next];
  const unitId = (await unitsOf(db, hall.territory_id))[kind];
  const column = { county: 't.district_id', duchy: 'd.region_id', kingdom: 'r.biome_id' }[kind];
  const upgradeKinds = Object.entries(UPGRADE_KIND).filter(([l]) => Number(l) >= next).map(([, k]) => k);
  const { rows: rivals } = await db.query(
    `SELECT b.id FROM buildings b JOIN territories t ON t.id = b.territory_id
       JOIN districts d ON d.id = t.district_id JOIN regions r ON r.id = d.region_id
      WHERE ${column} = $1 AND b.id <> $2 AND b.status NOT IN ('ruined', 'cancelled')
        AND ((b.kind = 'town_hall' AND b.upgrade_of IS NULL AND COALESCE((b.state->>'level')::int, 1) >= $3)
          OR (b.kind = ANY($4::text[]) AND b.status = 'site'))`,
    [unitId, hall.id, next, upgradeKinds]
  );
  if (rivals.length) throw new SettlementError('taken', { title: kind });
  const { rows: [site] } = await db.query(
    'INSERT INTO buildings (territory_id, q, r, kind, house_id, upgrade_of) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
    [hall.territory_id, hall.q, hall.r, UPGRADE_KIND[next], hall.house_id, hall.id]
  );
  return site;
}

/** Стройка улучшения закончена: ратуша получает уровень, стройплощадка закрывается. */
async function completeUpgrade(db, site) {
  const def = BUILDINGS[site.kind];
  await db.query('UPDATE buildings SET state = state || $2 WHERE id = $1', [site.upgrade_of, JSON.stringify({ level: def.level })]);
  await db.query("UPDATE buildings SET status = 'cancelled' WHERE id = $1", [site.id]);
}

/** Сколько построек и жителей у поселения (для цены плотности). */
async function density(db, hall, now) {
  const { rows: [b] } = await db.query(
    "SELECT count(*)::int AS n FROM buildings WHERE territory_id = $1 AND upgrade_of IS NULL AND status IN ('active', 'neglected')",
    [hall.territory_id]
  );
  const { rows: [r] } = await db.query(
    `SELECT count(*)::int AS n FROM shelters s JOIN buildings b ON b.id = s.building_id
      WHERE b.territory_id = $1 AND b.status = 'active' AND (s.paid_until IS NULL OR s.paid_until > $2)`,
    [hall.territory_id, now]
  );
  return { buildings: b.n, residents: r.n };
}

/** Новые грязь, болезни, преступность за сутки (чистое правило). */
function nextProblems({ filth, disease, crime }, { buildings, residents, size }) {
  const S = SETTLEMENT;
  const clamp = (x) => Math.max(0, Math.min(S.problemMax, Math.round(x)));
  const f = clamp(filth + Math.max(S.filth.min, (buildings * S.filth.perBuilding + residents * S.filth.perResident) / S.filth.divisor));
  const d = clamp(f >= S.problemThreshold ? disease + f / S.disease.fromFilthDivisor : disease - S.disease.decay);
  const c = clamp(crime + (buildings + residents) / S.crime.divisor - size);
  return { filth: f, disease: d, crime: c };
}

async function notifyOwner(db, hall, key, params = {}) {
  const { rows: [h] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [hall.house_id]);
  const t = await land.getTerritory(db, hall.territory_id);
  if (h) await events.enqueueMessage(db, { chatId: h.user_id, payload: { key, params, localized: { territory: { ru: t.name_ru, en: t.name_en } } } });
}

/** Воры: 10 % одной случайной стопки с одного склада поселения. */
async function theft(db, hall, random) {
  const { rows: stacks } = await db.query(
    `SELECT i.* FROM items i JOIN buildings b ON b.id = i.container_id
      WHERE i.container_type = 'storage' AND b.territory_id = $1 AND b.status IN ('active', 'neglected')
        AND i.type_key NOT LIKE 'coin\\_%' ORDER BY i.id`, // монет на складах нет (GDD §4.4.1)
    [hall.territory_id]
  );
  if (!stacks.length) return null;
  const item = stacks[Math.floor(random() * stacks.length)];
  const q = Math.max(1, Math.floor(Number(item.quantity) * SETTLEMENT.theftShare));
  if (q >= Number(item.quantity)) await db.query('DELETE FROM items WHERE id = $1', [item.id]);
  else await db.query('UPDATE items SET quantity = quantity - $2 WHERE id = $1', [item.id, q]);
  const { rows: [st] } = await db.query('SELECT house_id FROM buildings WHERE id = $1', [item.container_id]);
  await events.addJournalEntry(db, { houseId: st.house_id, type: 'settlement.theft', params: { item: item.type_key, quantity: q } });
  const { rows: [h] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [st.house_id]);
  if (h) await events.enqueueMessage(db, { chatId: h.user_id, payload: { key: 'settlement.theft', params: { quantity: q }, keys: { item: `item.${item.type_key}` } } });
  return { typeKey: item.type_key, quantity: q };
}

/** Суточный тик всех поселений: показатели, болезнь жителей, кражи. */
async function tick(db, now, random = Math.random) {
  const { rows: halls } = await db.query(
    "SELECT * FROM buildings WHERE kind = 'town_hall' AND upgrade_of IS NULL AND status IN ('active', 'neglected') ORDER BY id FOR UPDATE"
  );
  for (const hall of halls) {
    const size = (await settlementOf(db, hall.territory_id))?.size || 0;
    const prev = { filth: metric(hall, 'filth'), disease: metric(hall, 'disease'), crime: metric(hall, 'crime') };
    const next = nextProblems(prev, { ...(await density(db, hall, now)), size });
    await db.query('UPDATE buildings SET state = state || $2 WHERE id = $1', [hall.id, JSON.stringify(next)]);
    for (const m of METRICS) {
      if (prev[m] < SETTLEMENT.problemThreshold && next[m] >= SETTLEMENT.problemThreshold) {
        await notifyOwner(db, { ...hall }, `settlement.alarm_${m}`, { value: next[m] });
      }
    }
    if (next.disease >= SETTLEMENT.problemThreshold) {
      // Жители болеют до следующего тика (массовое обновление — без last_active_at).
      await db.query(
        `UPDATE slimes SET sick_until = $2 WHERE id IN (SELECT s.slime_id FROM shelters s JOIN buildings b ON b.id = s.building_id
            WHERE b.territory_id = $1 AND (s.paid_until IS NULL OR s.paid_until > $3))`,
        [hall.territory_id, new Date(now.getTime() + SETTLEMENT.sickHours * HOUR), now]
      );
    }
    if (next.crime >= SETTLEMENT.problemThreshold) await theft(db, hall, random);
  }
  return halls.length;
}

/** Городское дело закончено: показатель ратуши ниже на 5 + практика/20. @returns новое значение */
async function work(db, hallId, role, practice) {
  const m = SETTLEMENT.roles[role].metric;
  const cut = SETTLEMENT.work.base + Math.floor(Number(practice) * SETTLEMENT.work.perPractice);
  const { rows: [b] } = await db.query(
    `UPDATE buildings SET state = state || jsonb_build_object($2::text, GREATEST(0, COALESCE((state->>$2)::int, 0) - $3))
      WHERE id = $1 AND status = 'active' RETURNING state`,
    [hallId, m, cut]
  );
  return b ? { metric: m, value: Number(b.state[m]), cut } : null;
}

async function scheduleTick(db, now) {
  const { rows } = await db.query("SELECT 1 FROM scheduled_events WHERE type = $1 AND status = 'pending' LIMIT 1", [TICK_EVENT]);
  if (rows.length) return false;
  await events.scheduleEvent(db, { type: TICK_EVENT, dueAt: new Date(now.getTime() + SETTLEMENT.tickHours * HOUR), payload: {} });
  return true;
}

async function handleTickEvent(db, event, now) {
  await tick(db, now);
  await events.scheduleEvent(db, { type: TICK_EVENT, dueAt: new Date(now.getTime() + SETTLEMENT.tickHours * HOUR), payload: {} });
  return 'done';
}

module.exports = {
  SettlementError, TICK_EVENT, SIZES, levelOf, hallOf, allowedLevel, settlementOf, sizeOf, sickHere, restBonus,
  startUpgrade, completeUpgrade, nextProblems, density, tick, work, theft, scheduleTick, handleTickEvent
};
