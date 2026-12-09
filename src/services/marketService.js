'use strict';

// Рынок (GDD §6.1; техдизайн слоя 7, §7): лоты за монеты со сроком, сбор за выставление
// (сгорает), комиссия с продажи владельцу рынка, выручка на рынке на счёте рода продавца.
// Функции работают в транзакции вызывающего; слайм должен стоять на клетке рынка.

const { SETTLEMENT } = require('../constants/settlement');
const items = require('../repositories/items');
const players = require('../repositories/players');
const events = require('../repositories/events');
const trades = require('../repositories/trades');
const gathering = require('../sim/gathering');
const landService = require('./landService');
const houseService = require('./houseService');
const { practice } = require('./practice');
const { MARKET } = require('../constants/buildings');
const { ITEM_TYPES } = require('../constants/items');

const LOT = 'lot';
const DAY = 24 * 60 * 60 * 1000;

class MarketError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // no_market | no_access | no_item | equipped | limit | no_coins | no_room | lot_closed | expired | own_lot | not_seller | empty
    this.details = details;
  }
}

/** Рынок на клетке слайма, которым он может пользоваться (по доступу земли). */
async function marketHere(db, slime) {
  const here = await landService.buildingHere(db, slime, 'market');
  if (!here) throw new MarketError('no_market');
  if (!here.usable) throw new MarketError('no_access');
  return here;
}

function commission(market) {
  return Number(market.state?.commission ?? MARKET.commissionDefault);
}

/** Открытые лоты рынка (не проданы и не истекли). */
async function openLots(db, marketId, now) {
  const { rows } = await db.query(
    `SELECT l.*, i.quantity, i.quality FROM market_lots l JOIN items i ON i.container_type = $1 AND i.container_id = l.id
      WHERE l.market_id = $2 AND l.closed_at IS NULL AND l.expires_at > $3 ORDER BY l.type_key, l.price, l.id`,
    [LOT, marketId, now]
  );
  return rows.map((r) => ({ ...r, quantity: Number(r.quantity) }));
}

/** Лоты рода на рынке (и действующие, и истёкшие, но не забранные). */
async function houseLots(db, marketId, houseId) {
  const { rows } = await db.query(
    `SELECT l.*, i.quantity, i.quality FROM market_lots l JOIN items i ON i.container_type = $1 AND i.container_id = l.id
      WHERE l.market_id = $2 AND l.seller_house_id = $3 AND l.closed_at IS NULL ORDER BY l.id`,
    [LOT, marketId, houseId]
  );
  return rows.map((r) => ({ ...r, quantity: Number(r.quantity) }));
}

async function account(db, marketId, houseId) {
  const { rows } = await db.query(
    'SELECT coin, amount FROM market_accounts WHERE market_id = $1 AND house_id = $2 AND amount > 0 ORDER BY coin',
    [marketId, houseId]
  );
  return rows;
}

/** Сбор за выставление: 2 % стоимости, минимум 1 монета; в поселении размера L — −10 % × L. */
function listingFee(quantity, price, size = 0) {
  return Math.max(1, Math.ceil(quantity * price * MARKET.listingFee * (1 - SETTLEMENT.bonus.listingFee * size)));
}

/**
 * Выставить лот: стопка (или её часть) из сумки по цене за штуку в металле coin.
 * Сбор за выставление списывается из сумки и сгорает.
 */
async function listLot(db, slime, { itemId, quantity, coin, price, afk = false, now }) {
  const here = await marketHere(db, slime);
  if (!MARKET.coins.includes(coin) || !(price > 0)) throw new MarketError('no_item');
  const { rows } = await db.query(
    "SELECT * FROM items WHERE id = $1 AND container_type = 'slime' AND container_id = $2 FOR UPDATE",
    [itemId, slime.id]
  );
  const item = rows[0];
  if (!item || !ITEM_TYPES[item.type_key]) throw new MarketError('no_item');
  if (item.equipped_slot) throw new MarketError('equipped');
  const lots = await houseLots(db, here.building.id, slime.house_id);
  if (lots.length >= MARKET.lotsPerHouse) throw new MarketError('limit', { max: MARKET.lotsPerHouse });
  const q = Math.max(1, Math.min(Number(item.quantity), Number(quantity) || Number(item.quantity)));
  const fee = listingFee(q, price, await require('./settlementService').sizeOf(db, here.building.territory_id));
  // Сбор берём до того, как вещь уйдёт на рынок: монеты могут быть и самим товаром.
  const have = (await items.countByType(db, slime.id))[coin] || 0;
  const coinsInLot = item.type_key === coin ? q : 0;
  if (have - coinsInLot < fee) throw new MarketError('no_coins', { coin, amount: fee });
  if (here.toll) await landService.payToll(db, slime, here.toll);
  await items.takeFromInventory(db, slime.id, coin, fee);
  const fresh = (await db.query('SELECT * FROM items WHERE id = $1', [item.id])).rows[0];
  const { rows: [lot] } = await db.query(
    `INSERT INTO market_lots (market_id, seller_house_id, seller_slime_id, type_key, coin, price, afk, created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [here.building.id, slime.house_id, slime.id, item.type_key, coin, price, afk, now, new Date(now.getTime() + MARKET.lotDays * DAY)]
  );
  if (!fresh) throw new MarketError('no_item');
  await trades.moveItem(db, fresh, Math.min(q, Number(fresh.quantity)), LOT, lot.id);
  const owner = await players.getSlimeOwner(db, slime.id);
  await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'market.listed', params: { item: item.type_key, quantity: q, coin, price, fee } });
  return { lot, fee, quantity: q };
}

/** Положить из строки-источника quantity штук в сумку слайма (часть стопки — отдельно). */
async function toInventory(db, slime, row, quantity) {
  const limits = await items.inventoryLimits(db, slime.id);
  if (gathering.inventoryFits(await items.listInventory(db, slime.id), row.type_key, quantity, limits)) throw new MarketError('no_room');
  const movedId = await trades.moveItem(db, row, quantity, 'transit', row.container_id);
  const moved = (await db.query('SELECT * FROM items WHERE id = $1', [movedId])).rows[0];
  await trades.deliver(db, { ...moved, quantity: Number(moved.quantity) }, { slimeId: slime.id, houseId: slime.house_id });
}

/** Купить quantity штук из лота. Монеты — из сумки; продавцу — на счёт за вычетом комиссии. */
async function buy(db, slime, lotId, quantity, now) {
  const here = await marketHere(db, slime);
  const { rows: [lot] } = await db.query('SELECT * FROM market_lots WHERE id = $1 AND market_id = $2 FOR UPDATE', [lotId, here.building.id]);
  if (!lot || lot.closed_at) throw new MarketError('lot_closed');
  if (new Date(lot.expires_at) <= now) throw new MarketError('expired');
  if (lot.seller_house_id === slime.house_id) throw new MarketError('own_lot');
  const { rows: [row] } = await db.query('SELECT * FROM items WHERE container_type = $1 AND container_id = $2 FOR UPDATE', [LOT, lot.id]);
  const q = Math.max(1, Math.min(Number(row.quantity), Number(quantity) || Number(row.quantity)));
  const total = q * lot.price;
  if (((await items.countByType(db, slime.id))[lot.coin] || 0) < total) throw new MarketError('no_coins', { coin: lot.coin, amount: total });
  if (here.toll) await landService.payToll(db, slime, here.toll);
  await items.takeFromInventory(db, slime.id, lot.coin, total);
  await toInventory(db, slime, row, q);

  const fee = Math.floor((total * commission(here.building)) / 100);
  if (fee > 0) await houseService.income(db, here.building.house_id, here.building.territory_id, lot.coin, fee);
  await db.query(
    `INSERT INTO market_accounts (market_id, house_id, coin, amount) VALUES ($1, $2, $3, $4)
     ON CONFLICT (market_id, house_id, coin) DO UPDATE SET amount = market_accounts.amount + EXCLUDED.amount`,
    [here.building.id, lot.seller_house_id, lot.coin, total - fee]
  );
  if (q >= Number(row.quantity)) await db.query('UPDATE market_lots SET closed_at = $2 WHERE id = $1', [lot.id, now]);

  // Торговля растёт у обоих; освоение — только от ручных сделок.
  await practice(db, slime, 'trading', { manual: !require('../sim/autoplay').isAuto(slime), now });
  const seller = await players.getSlime(db, lot.seller_slime_id);
  if (seller) await practice(db, seller, 'trading', { manual: !lot.afk, now });
  const sellerOwner = await players.getSlimeOwner(db, lot.seller_slime_id);
  await events.addJournalEntry(db, { houseId: sellerOwner.house_id, slimeId: lot.seller_slime_id, type: 'market.sold', params: { item: lot.type_key, quantity: q, coin: lot.coin, total: total - fee } });
  await events.enqueueMessage(db, {
    chatId: sellerOwner.user_id,
    payload: { key: 'market.sold', params: { quantity: q, total: total - fee }, keys: { item: `item.${lot.type_key}`, coin: `item.${lot.coin}` } }
  });
  return { quantity: q, total, fee };
}

/** Забрать свой лот (до срока — снять с продажи; после — забрать истёкший). Сбор не возвращается. */
async function takeBack(db, slime, lotId, now) {
  const here = await marketHere(db, slime);
  const { rows: [lot] } = await db.query('SELECT * FROM market_lots WHERE id = $1 AND market_id = $2 FOR UPDATE', [lotId, here.building.id]);
  if (!lot || lot.closed_at) throw new MarketError('lot_closed');
  if (lot.seller_house_id !== slime.house_id) throw new MarketError('not_seller');
  const { rows: [row] } = await db.query('SELECT * FROM items WHERE container_type = $1 AND container_id = $2 FOR UPDATE', [LOT, lot.id]);
  await toInventory(db, slime, row, Number(row.quantity));
  await db.query('UPDATE market_lots SET closed_at = $2 WHERE id = $1', [lot.id, now]);
  return { typeKey: lot.type_key, quantity: Number(row.quantity) };
}

/** Забрать выручку рода с рынка в сумку. */
async function collect(db, slime) {
  const here = await marketHere(db, slime);
  const acc = await account(db, here.building.id, slime.house_id);
  if (!acc.length) throw new MarketError('empty');
  const limits = await items.inventoryLimits(db, slime.id);
  const inv = await items.listInventory(db, slime.id);
  const got = [];
  for (const a of acc) {
    if (gathering.inventoryFits(inv, a.coin, a.amount, limits)) throw new MarketError('no_room');
    await items.addToInventory(db, slime.id, { typeKey: a.coin, quantity: a.amount });
    inv.push({ type_key: a.coin, quantity: a.amount });
    await db.query('UPDATE market_accounts SET amount = 0 WHERE market_id = $1 AND house_id = $2 AND coin = $3', [here.building.id, slime.house_id, a.coin]);
    got.push({ coin: a.coin, amount: a.amount });
  }
  return got;
}

async function setCommission(db, slime, marketId, pct) {
  const { rows: [b] } = await db.query('SELECT * FROM buildings WHERE id = $1 FOR UPDATE', [marketId]);
  if (!b || b.kind !== 'market' || b.house_id !== slime.house_id) throw new MarketError('no_access');
  await db.query('UPDATE buildings SET state = state || $2 WHERE id = $1', [b.id, JSON.stringify({ commission: pct })]);
}

module.exports = {
  MarketError, marketHere, commission, openLots, houseLots, account, listingFee, listLot, buy, takeBack, collect, setCommission
};
