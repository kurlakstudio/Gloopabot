'use strict';

// Замок, цитадель, королевский дворец и выкуп земли (GDD §3.9.3a). Функции работают внутри
// транзакции вызывающего. Улучшение — стройка на клетке усадьбы (buildings.upgrade_of), усадьба
// всё это время работает; готово — ступень в state.level усадьбы, стройплощадка закрывается.

const land = require('../repositories/land');
const treasury = require('../repositories/treasury');
const events = require('../repositories/events');
const worldFeed = require('./worldFeedService');
const { BUILDINGS } = require('../constants/buildings');
const { SEAT_KIND, SEAT_TITLE, BUYOUT } = require('../constants/seats');
const { seatLevel, shownKind } = require('../sim/building');
const { YEAR } = require('../constants/world');

const DAY = 24 * 60 * 60 * 1000;
const SEAT_KINDS = Object.values(SEAT_KIND);

class SeatError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // no_manor | not_owner | not_here | max | upgrading | other_seat | need_title | no_seat | bought_today | not_available | no_money
    this.details = details;
  }
}

/** Сутки МСК, которым принадлежит момент: «2026-12-26». */
const dayKey = (now) => new Date(new Date(now).getTime() + YEAR.tzOffsetMin * 60000).toISOString().slice(0, 10);
/** Когда начнутся следующие сутки МСК. */
const nextDayAt = (now) => new Date(Date.parse(`${dayKey(now)}T00:00:00Z`) - YEAR.tzOffsetMin * 60000 + DAY);

// ── Улучшение усадьбы ─────────────────────────────────────────────────────────

/** Держит ли род титул kind на единицу карты, где лежит территория. */
async function holdsTitleAt(db, houseId, kind, territoryId) {
  const { rows } = await db.query(
    `SELECT 1 FROM territories t JOIN districts d ON d.id = t.district_id JOIN regions r ON r.id = d.region_id
       JOIN titles ti ON ti.house_id = $1 AND ti.kind = $2
        AND ti.unit_id = CASE $2 WHEN 'county' THEN d.id WHEN 'duchy' THEN r.id ELSE r.biome_id END
      WHERE t.id = $3`,
    [houseId, kind, territoryId]
  );
  return rows.length > 0;
}

/** Стройка улучшения этой усадьбы (или null). */
async function siteOf(db, manorId) {
  const { rows } = await db.query("SELECT * FROM buildings WHERE upgrade_of = $1 AND status = 'site' LIMIT 1", [manorId]);
  return rows[0] || null;
}

/** Есть ли у рода другая улучшенная (или улучшаемая) усадьба: такая — одна на род. */
async function hasOtherSeat(db, houseId, manorId) {
  const { rows } = await db.query(
    `SELECT 1 FROM buildings WHERE house_id = $1 AND (
        (kind = 'manor' AND id <> $2 AND status IN ('active', 'neglected') AND COALESCE((state->>'level')::int, 1) > 1)
        OR (kind = ANY($3::text[]) AND status = 'site' AND upgrade_of <> $2)) LIMIT 1`,
    [houseId, manorId, SEAT_KINDS]
  );
  return rows.length > 0;
}

/**
 * Следующая ступень усадьбы: { kind, title, cost, blocked, siteId }; blocked — код SeatError, почему
 * заложить нельзя (без учёта места слайма), null — можно. Выше ступеней нет — null.
 */
async function nextStep(db, manor) {
  const level = seatLevel(manor) + 1;
  const kind = SEAT_KIND[level];
  if (!kind) return null;
  const site = await siteOf(db, manor.id);
  const title = SEAT_TITLE[level];
  let blocked = null;
  if (site) blocked = 'upgrading';
  else if (manor.status !== 'active') blocked = 'no_manor';
  else if (await hasOtherSeat(db, manor.house_id, manor.id)) blocked = 'other_seat';
  else if (!(await holdsTitleAt(db, manor.house_id, title, manor.territory_id))) blocked = 'need_title';
  return { kind, title, cost: BUILDINGS[kind].cost, blocked, siteId: site ? Number(site.id) : null };
}

/** Заложить улучшение: род-владелец, стоя у своей усадьбы. */
async function startUpgrade(db, slime, manorId) {
  await db.query('SELECT 1 FROM houses WHERE id = $1 FOR UPDATE', [slime.house_id]); // две усадьбы рода — по очереди
  const manor = await land.getBuilding(db, manorId, { forUpdate: true });
  if (!manor || manor.kind !== 'manor' || manor.upgrade_of || manor.status !== 'active') throw new SeatError('no_manor');
  if (Number(manor.house_id) !== Number(slime.house_id)) throw new SeatError('not_owner');
  if (manor.q !== slime.q || manor.r !== slime.r || slime.state === 'dead') throw new SeatError('not_here');
  const step = await nextStep(db, manor);
  if (!step) throw new SeatError('max');
  if (step.blocked) throw new SeatError(step.blocked, { title: step.title });
  const { rows: [site] } = await db.query(
    'INSERT INTO buildings (territory_id, q, r, kind, house_id, upgrade_of) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
    [manor.territory_id, manor.q, manor.r, step.kind, manor.house_id, manor.id]
  );
  await events.addJournalEntry(db, { houseId: slime.house_id, slimeId: slime.id, type: 'build.site', params: { kind: step.kind } });
  return site;
}

/** Улучшение достроено: усадьбе — ступень и прибавка прочности (урон остаётся), стройплощадка закрывается. */
async function completeUpgrade(db, site) {
  const manor = await land.getBuilding(db, site.upgrade_of, { forUpdate: true });
  await land.setStatus(db, site.id, 'cancelled');
  if (!manor || !['active', 'neglected'].includes(manor.status)) return null;
  const was = BUILDINGS[shownKind(manor)].durability;
  const def = BUILDINGS[site.kind];
  const durability = Number(manor.durability ?? was) + def.durability - was;
  await db.query('UPDATE buildings SET state = state || $2, durability = $3 WHERE id = $1', [manor.id, JSON.stringify({ level: def.level }), durability]);
  return manor;
}

/** Постройка разрушена — её стройка улучшения отменяется, снесённое возвращается вкладчикам. */
async function dropUpgrade(db, buildingId, now) {
  const site = await siteOf(db, buildingId);
  if (site) await require('./landService').cancelSite(db, site, now);
}

// ── Выкуп земли ───────────────────────────────────────────────────────────────

/**
 * Право выкупа: улучшенная усадьба рода и титулы, которые она «тянет» (замок — графства, цитадель —
 * и герцогства, дворец — и королевства). Титулов нет или усадьба в запустении — active: false.
 */
async function rightsOf(db, houseId) {
  const { rows: [seat] } = await db.query(
    `SELECT * FROM buildings WHERE house_id = $1 AND kind = 'manor' AND upgrade_of IS NULL AND status IN ('active', 'neglected')
        AND COALESCE((state->>'level')::int, 1) > 1
      ORDER BY (status = 'active') DESC, (state->>'level')::int DESC, id LIMIT 1`, [houseId]
  );
  if (!seat) return { seat: null, titles: [], active: false };
  const kinds = Object.entries(SEAT_TITLE).filter(([l]) => Number(l) <= seatLevel(seat)).map(([, k]) => k);
  const { rows: titles } = await db.query('SELECT kind, unit_id FROM titles WHERE house_id = $1 AND kind = ANY($2::text[])', [houseId, kinds]);
  return { seat, titles, active: seat.status === 'active' && titles.length > 0 };
}

/**
 * Ничьи земли в де-юре границах, которые можно выкупить. Не продаются: стартовая зона, данж
 * (сначала страж руин) и земля, где другой род уже строит усадьбу.
 */
async function landsFor(db, houseId, titles) {
  if (!titles.length) return [];
  const units = (kind) => titles.filter((t) => t.kind === kind).map((t) => Number(t.unit_id));
  const { rows } = await db.query(
    `SELECT t.id, t.name_ru, t.name_en, d.name_ru AS district_ru, d.name_en AS district_en
       FROM territories t JOIN districts d ON d.id = t.district_id JOIN regions r ON r.id = d.region_id
      WHERE t.owner_house_id IS NULL AND NOT t.is_starter_zone
        AND (d.id = ANY($2::int[]) OR r.id = ANY($3::int[]) OR r.biome_id = ANY($4::int[]))
        AND NOT EXISTS (SELECT 1 FROM raid_bosses b WHERE b.territory_id = t.id AND b.resource = 'ruins' AND b.defeated_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM buildings b WHERE b.territory_id = t.id AND b.kind = 'manor' AND b.status = 'site' AND b.house_id <> $1)
      ORDER BY d.id, t.id`,
    [houseId, units('county'), units('duchy'), units('kingdom')]
  );
  return rows;
}

/** Всё для экрана «Выкуп земель». Титула графа и выше и улучшенной усадьбы нет — null: показывать нечего. */
async function buyoutOf(db, houseId, now = new Date()) {
  const { seat, titles, active } = await rightsOf(db, houseId);
  if (!seat) {
    const { rows } = await db.query('SELECT 1 FROM titles WHERE house_id = $1 LIMIT 1', [houseId]);
    if (!rows.length) return null;
  }
  const { rows: today } = await db.query('SELECT 1 FROM land_purchases WHERE house_id = $1 AND day = $2::date', [houseId, dayKey(now)]);
  return {
    seat: seat ? { id: Number(seat.id), kind: shownKind(seat), status: seat.status } : null, active,
    lands: active ? await landsFor(db, houseId, titles) : [],
    nextAt: today.length ? nextDayAt(now) : null,
    price: BUYOUT.price, coin: BUYOUT.coin, holdDays: BUYOUT.holdDays, have: await treasury.count(db, houseId, BUYOUT.coin)
  };
}

/** Выкупить территорию: земля сразу своя, на срок закрепления — за него надо построить усадьбу. */
async function buyLand(db, houseId, territoryId, now = new Date()) {
  await db.query('SELECT 1 FROM houses WHERE id = $1 FOR UPDATE', [houseId]); // двойное нажатие — по очереди
  const t = await land.getTerritory(db, territoryId, { forUpdate: true });
  const { seat, titles, active } = await rightsOf(db, houseId);
  if (!active) throw new SeatError('no_seat');
  const { rows: today } = await db.query('SELECT 1 FROM land_purchases WHERE house_id = $1 AND day = $2::date', [houseId, dayKey(now)]);
  if (today.length) throw new SeatError('bought_today');
  if (!t || !(await landsFor(db, houseId, titles)).some((x) => Number(x.id) === Number(t.id))) throw new SeatError('not_available');
  if (!(await treasury.take(db, houseId, BUYOUT.coin, BUYOUT.price))) throw new SeatError('no_money', { n: BUYOUT.price });
  const holdUntil = new Date(new Date(now).getTime() + BUYOUT.holdDays * DAY);
  await db.query(
    'INSERT INTO land_purchases (house_id, territory_id, day, coin, price, hold_until, bought_at) VALUES ($1, $2, $3::date, $4, $5, $6, $7)',
    [houseId, t.id, dayKey(now), BUYOUT.coin, BUYOUT.price, holdUntil, now]
  );
  await land.setOwner(db, t.id, houseId, now);
  await db.query('UPDATE territories SET hold_until = $2 WHERE id = $1', [t.id, holdUntil]);
  await require('./ruinsService').clearOnClaim(db, t.id);
  await worldFeed.onLandBought(db, houseId, t, shownKind(seat));
  await worldFeed.announceTitles(db); // земли прибавилось — мог появиться титул
  return { territoryId: Number(t.id), name: { ru: t.name_ru, en: t.name_en }, price: BUYOUT.price, holdDays: BUYOUT.holdDays, holdUntil };
}

/** Земля на закреплении после выкупа (а не после войны): засчитывается только усадьба. */
async function isBoughtHold(db, t) {
  const { rows } = await db.query(
    'SELECT 1 FROM land_purchases WHERE territory_id = $1 AND house_id = $2 AND hold_until = $3 LIMIT 1', [t.id, t.owner_house_id, t.hold_until]
  );
  return rows.length > 0;
}

module.exports = { SeatError, dayKey, nextDayAt, nextStep, startUpgrade, completeUpgrade, dropUpgrade, rightsOf, buyoutOf, buyLand, isBoughtHold };
