'use strict';

// Мировой аукцион земли и слаймов (GDD §7.1.1; техдизайн слоя 9, §2a). Только за вдохновение:
// цена — в днях, ставка — предметы вдохновения из запаса рода (лучшая лежит в эскроу, перебитая
// возвращается). Срок 1/3/7 дней, выкуп по желанию продавца, сбор 10 % сгорает.
// Функции — в транзакции вызывающего.

const players = require('../repositories/players');
const events = require('../repositories/events');
const land = require('../repositories/land');
const realmService = require('./realmService');
const { AUCTION } = require('../constants/realm');
const { INSPIRATION } = require('../constants/inspiration');

const ESCROW = 'auction_bid';
const STOCK = INSPIRATION.stockContainer;
const END_EVENT = 'auction.end';
const DAY = 24 * 60 * 60 * 1000;
const DENOM = AUCTION.denominations;
const KEYS = Object.keys(DENOM).sort((a, b) => DENOM[b] - DENOM[a]);

class AuctionError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // bad_params | not_yours | starter | last_slime | busy | on_auction | closed | own_lot | low_bid | no_inspiration | has_bids
    this.details = details;
  }
}

/** Сколько предметов каждого вида дают ровно days (или null). counts: { type_key: n }. */
function exactPayment(days, counts) {
  // Немного видов и небольшие суммы — перебор по 30- и 7-дневным, остаток — однодневными.
  for (let a = Math.min(counts.inspiration_30d || 0, Math.floor(days / 30)); a >= 0; a--) {
    for (let b = Math.min(counts.inspiration_7d || 0, Math.floor((days - 30 * a) / 7)); b >= 0; b--) {
      const c = days - 30 * a - 7 * b;
      if (c <= (counts.inspiration_1d || 0)) return { inspiration_30d: a, inspiration_7d: b, inspiration_1d: c };
    }
  }
  return null;
}

/**
 * Чем оплатить days: ровно, а если нельзя — ближайшим набором не меньше (сдача вернётся
 * предметами помельче). @returns {{ pay: {type: n}, total: number }|null}
 */
function coverPayment(days, counts) {
  const exact = exactPayment(days, counts);
  if (exact) return { pay: exact, total: days };
  let best = null;
  for (let a = 0; a <= (counts.inspiration_30d || 0); a++) {
    for (let b = 0; b <= (counts.inspiration_7d || 0); b++) {
      const c = Math.max(0, days - 30 * a - 7 * b);
      if (c > (counts.inspiration_1d || 0)) continue;
      const total = 30 * a + 7 * b + c;
      if (!best || total < best.total) best = { pay: { inspiration_30d: a, inspiration_7d: b, inspiration_1d: c }, total };
    }
  }
  return best;
}

/** Разложить days на предметы (сдача и выплата продавцу: дробление вниз допустимо). */
function decompose(days) {
  const out = {};
  let left = days;
  for (const k of KEYS) {
    const n = Math.floor(left / DENOM[k]);
    if (n) out[k] = n;
    left -= n * DENOM[k];
  }
  return out;
}

async function stockCounts(db, houseId) {
  const { rows } = await db.query('SELECT type_key, quantity FROM items WHERE container_type = $1 AND container_id = $2', [STOCK, houseId]);
  return Object.fromEntries(rows.filter((r) => DENOM[r.type_key]).map((r) => [r.type_key, Number(r.quantity)]));
}

async function addStock(db, houseId, typeKey, n) {
  if (n <= 0) return;
  await db.query(
    `INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (container_id, type_key) WHERE container_type = '${STOCK}'
     DO UPDATE SET quantity = items.quantity + EXCLUDED.quantity`,
    [typeKey, n, STOCK, houseId]
  );
}

async function takeStock(db, houseId, typeKey, n) {
  if (n <= 0) return;
  const { rows: [r] } = await db.query('SELECT id, quantity FROM items WHERE container_type = $1 AND container_id = $2 AND type_key = $3 FOR UPDATE', [STOCK, houseId, typeKey]);
  if (Number(r.quantity) === n) await db.query('DELETE FROM items WHERE id = $1', [r.id]);
  else await db.query('UPDATE items SET quantity = quantity - $2 WHERE id = $1', [r.id, n]);
}

async function escrowOf(db, lotId) {
  const { rows } = await db.query('SELECT id, type_key, quantity FROM items WHERE container_type = $1 AND container_id = $2 FOR UPDATE', [ESCROW, lotId]);
  return rows.map((r) => ({ ...r, quantity: Number(r.quantity) }));
}

/** Вернуть ставку из эскроу в запас рода. */
async function refund(db, lotId, houseId) {
  for (const e of await escrowOf(db, lotId)) await addStock(db, houseId, e.type_key, e.quantity);
  await db.query('DELETE FROM items WHERE container_type = $1 AND container_id = $2', [ESCROW, lotId]);
}

async function getLot(db, id, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM auction_lots WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] || null;
}

async function onAuction(db, { territoryId = null, slimeId = null }) {
  const { rows } = await db.query(
    "SELECT 1 FROM auction_lots WHERE status = 'open' AND (territory_id = $1 OR slime_id = $2)",
    [territoryId, slimeId]
  );
  return rows.length > 0;
}

/** Выставить землю или слайма. */
async function list(db, houseId, { kind, territoryId = null, slimeId = null, startDays, buyoutDays = null, days, now }) {
  if (!['territory', 'slime'].includes(kind) || !AUCTION.days.includes(days) || !(startDays > 0)
    || (buyoutDays && buyoutDays <= startDays)) throw new AuctionError('bad_params');
  if (kind === 'territory') {
    const t = await land.getTerritory(db, territoryId, { forUpdate: true });
    if (!t || t.owner_house_id !== houseId) throw new AuctionError('not_yours');
    if (t.is_starter_zone) throw new AuctionError('starter');
  } else {
    const s = await players.getSlime(db, slimeId, { forUpdate: true });
    if (!s || s.house_id !== houseId) throw new AuctionError('not_yours');
    const { rows: [c] } = await db.query('SELECT count(*)::int AS n FROM slimes WHERE house_id = $1', [houseId]);
    if (c.n <= 1) throw new AuctionError('last_slime');
  }
  if (await onAuction(db, { territoryId, slimeId })) throw new AuctionError('on_auction');
  const { rows: [lot] } = await db.query(
    `INSERT INTO auction_lots (kind, territory_id, slime_id, seller_house_id, start_days, buyout_days, ends_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [kind, territoryId, slimeId, houseId, startDays, buyoutDays, new Date(now.getTime() + days * DAY), now]
  );
  await events.scheduleEvent(db, { type: END_EVENT, dueAt: lot.ends_at, payload: { lotId: Number(lot.id) } });
  return lot;
}

/** Минимальная ставка на лот. */
function minBid(lot) {
  return lot.best_days ? lot.best_days + 1 : lot.start_days;
}

/**
 * Ставка: ровно days дней вдохновения из запаса рода (в эскроу); прошлая лучшая — её роду.
 * Ставка не ниже цены выкупа — лот уходит сразу.
 */
async function bid(db, houseId, lotId, days, now) {
  const lot = await getLot(db, lotId, { forUpdate: true });
  if (!lot || lot.status !== 'open' || new Date(lot.ends_at) <= now) throw new AuctionError('closed');
  if (lot.seller_house_id === houseId) throw new AuctionError('own_lot');
  if (days < minBid(lot)) throw new AuctionError('low_bid', { min: minBid(lot) });
  const cover = coverPayment(days, await stockCounts(db, houseId));
  if (!cover) throw new AuctionError('no_inspiration', { days });
  if (lot.best_house_id) {
    await refund(db, lot.id, lot.best_house_id);
    await realmService.notifyHouse(db, lot.best_house_id, 'auction.outbid', { lot: Number(lot.id), days });
  }
  for (const [k, n] of Object.entries(cover.pay)) if (n) await takeStock(db, houseId, k, n);
  // В эскроу — ровно ставка; переплата — сдачей в запас рода.
  const held = cover.total === days ? cover.pay : decompose(days);
  for (const [k, n] of Object.entries(held)) {
    if (n) await db.query('INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ($1, $2, $3, $4)', [k, n, ESCROW, lot.id]);
  }
  for (const [k, n] of Object.entries(decompose(cover.total - days))) await addStock(db, houseId, k, n);
  await db.query('UPDATE auction_lots SET best_days = $2, best_house_id = $3 WHERE id = $1', [lot.id, days, houseId]);
  if (lot.buyout_days && days >= lot.buyout_days) {
    await finish(db, { ...lot, best_days: days, best_house_id: houseId }, now);
    return { bought: true };
  }
  return { bought: false };
}

/** Снять лот — только до первой ставки. */
async function cancel(db, houseId, lotId, now) {
  const lot = await getLot(db, lotId, { forUpdate: true });
  if (!lot || lot.status !== 'open') throw new AuctionError('closed');
  if (lot.seller_house_id !== houseId) throw new AuctionError('not_yours');
  if (lot.best_house_id) throw new AuctionError('has_bids');
  await db.query("UPDATE auction_lots SET status = 'cancelled', closed_at = $2 WHERE id = $1", [lot.id, now]);
}

/** Слайм — в род покупателя: с навыками, сумкой, снаряжением и остатком вдохновения. */
async function transferSlime(db, slimeId, houseId) {
  await db.query(
    `UPDATE slimes SET house_id = $2, ordinal = (SELECT COALESCE(max(ordinal), 0) + 1 FROM slimes WHERE house_id = $2),
            afk = false, afk_state = NULL, hold = false WHERE id = $1`,
    [slimeId, houseId]
  );
  await db.query('DELETE FROM shelters WHERE slime_id = $1', [slimeId]);
  // Продавец выбирал этого слайма — переключить на другого.
  await db.query(
    `UPDATE users u SET selected_slime_id = (SELECT s.id FROM slimes s JOIN houses h ON h.id = s.house_id
                                              WHERE h.user_id = u.user_id ORDER BY s.ordinal LIMIT 1)
      WHERE u.selected_slime_id = $1`,
    [slimeId]
  );
}

/** Итог торгов: лот — победителю, продавцу — вдохновение за вычетом 10 % (сгорает). */
async function finish(db, lot, now) {
  if (!lot.best_house_id) {
    await db.query("UPDATE auction_lots SET status = 'unsold', closed_at = $2 WHERE id = $1", [lot.id, now]);
    await realmService.notifyHouse(db, lot.seller_house_id, 'auction.unsold', { lot: Number(lot.id) });
    return 'unsold';
  }
  if (lot.kind === 'territory') {
    await realmService.transferTerritory(db, lot.territory_id, lot.best_house_id, now);
  } else {
    await transferSlime(db, lot.slime_id, lot.best_house_id);
  }
  // Выплата: сбор 10 % (вниз до целых дней) сгорает; остаток — предметами (сдача дроблением).
  const fee = Math.floor(lot.best_days * AUCTION.fee);
  let payout = lot.best_days - fee;
  for (const e of (await escrowOf(db, lot.id)).sort((x, y) => DENOM[y.type_key] - DENOM[x.type_key])) {
    const n = Math.min(e.quantity, Math.floor(payout / DENOM[e.type_key]));
    await addStock(db, lot.seller_house_id, e.type_key, n);
    payout -= n * DENOM[e.type_key];
  }
  for (const [k, n] of Object.entries(decompose(payout))) await addStock(db, lot.seller_house_id, k, n);
  await db.query('DELETE FROM items WHERE container_type = $1 AND container_id = $2', [ESCROW, lot.id]);
  await db.query("UPDATE auction_lots SET status = 'sold', closed_at = $2 WHERE id = $1", [lot.id, now]);
  await realmService.notifyHouse(db, lot.seller_house_id, 'auction.sold', { lot: Number(lot.id), days: lot.best_days - fee, fee });
  await realmService.notifyHouse(db, lot.best_house_id, 'auction.won', { lot: Number(lot.id), days: lot.best_days });
  return 'sold';
}

/** Обработчик `auction.end`. Слайм в бою — продажа через 10 минут. */
async function handleEndEvent(db, event, now) {
  const lot = await getLot(db, event.payload.lotId, { forUpdate: true });
  if (!lot || lot.status !== 'open') return 'stale';
  if (lot.kind === 'slime' && lot.best_house_id) {
    const s = await players.getSlime(db, lot.slime_id);
    if (['fight', 'pvp'].includes(s?.activity?.type)) {
      await events.scheduleEvent(db, { type: END_EVENT, dueAt: new Date(now.getTime() + 10 * 60 * 1000), payload: { lotId: Number(lot.id) } });
      return 'later';
    }
  }
  return finish(db, lot, now);
}

/** Открытые лоты для экрана: с названием территории или именем слайма. */
async function openLots(db, now) {
  const { rows } = await db.query(
    `SELECT l.*, t.name_ru, t.name_en, s.name AS slime_name
       FROM auction_lots l LEFT JOIN territories t ON t.id = l.territory_id LEFT JOIN slimes s ON s.id = l.slime_id
      WHERE l.status = 'open' AND l.ends_at > $1 ORDER BY l.ends_at`,
    [now]
  );
  return rows;
}

module.exports = {
  AuctionError, END_EVENT, exactPayment, coverPayment, decompose, list, bid, cancel, finish, handleEndEvent, openLots, getLot, minBid, stockCounts
};
