'use strict';

// Прямой обмен (GDD §6.1; техдизайн слоя 6, §6). Два слайма на одной клетке кладут вещи и монеты;
// сделка проходит, когда обе стороны подтвердили итоговый состав. Пока сделка открыта, вещи у
// системы (эскроу) — обмануть нельзя. Вдохновение из запаса рода можно передавать на расстоянии.

const players = require('../repositories/players');
const items = require('../repositories/items');
const treasury = require('../repositories/treasury');
const events = require('../repositories/events');
const repo = require('../repositories/trades');
const gathering = require('../sim/gathering');
const { INSPIRATION_ITEMS, INSPIRATION } = require('../constants/inspiration');
const { ITEM_TYPES } = require('../constants/items');

const EXPIRE_EVENT = 'trade.expire';
const TRADE_TTL_MS = 60 * 60 * 1000; // открытая сделка живёт час реального времени

class TradeError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // not_found | busy | not_here | same_house | dead | closed | no_item | remote_only | no_room | equipped
    this.details = details;
  }
}

function createTradeService({ database, clock }) {
  /** Сторона игрока в сделке: 'a' | 'b' и слаймы. */
  async function sideOf(db, trade, userId) {
    const house = await players.getHouseByUser(db, userId);
    const a = await players.getSlime(db, trade.a_slime_id);
    const b = await players.getSlime(db, trade.b_slime_id);
    if (house && a.house_id === house.id) return { side: 'a', me: a, other: b, house };
    if (house && b.house_id === house.id) return { side: 'b', me: b, other: a, house };
    throw new TradeError('not_found');
  }

  async function message(db, slime, key, params, tradeId) {
    const owner = await players.getSlimeOwner(db, slime.id);
    await events.enqueueMessage(db, {
      chatId: owner.user_id,
      payload: { key, slimeId: slime.id, params, buttons: tradeId ? [{ key: 'trade.btn_view', data: `t:v:${tradeId}` }] : [] }
    });
  }

  /**
   * Предложить обмен. Вещи — только встретившись на клетке; remote — только вдохновение.
   * @returns {object} сделка
   */
  async function open(fromSlimeId, toSlimeId, { remote = false } = {}) {
    return database.transaction(async (db) => {
      const [x, y] = [fromSlimeId, toSlimeId].sort((m, n) => m - n); // единый порядок блокировок
      await players.getSlime(db, x, { forUpdate: true });
      await players.getSlime(db, y, { forUpdate: true });
      const a = await players.getSlime(db, fromSlimeId);
      const b = await players.getSlime(db, toSlimeId);
      if (!a || !b) throw new TradeError('not_found');
      if (a.house_id === b.house_id) throw new TradeError('same_house');
      if (!remote && (a.q !== b.q || a.r !== b.r)) throw new TradeError('not_here');
      if (!remote && (a.state === 'dead' || b.state === 'dead')) throw new TradeError('dead');
      if (await repo.openTradeOf(db, a.id) || await repo.openTradeOf(db, b.id)) throw new TradeError('busy');
      const trade = await repo.createTrade(db, { aSlimeId: a.id, bSlimeId: b.id, remote });
      await events.scheduleEvent(db, {
        type: EXPIRE_EVENT, dueAt: new Date(clock.now().getTime() + TRADE_TTL_MS), payload: { tradeId: Number(trade.id) }
      });
      await message(db, b, remote ? 'trade.invite_remote' : 'trade.invite', { from: a.name, to: b.name }, trade.id);
      return trade;
    });
  }

  /** Открыть сделку для правки: блокировка, проверка стороны и статуса. */
  async function editable(db, tradeId, userId) {
    const trade = await repo.getTrade(db, tradeId, { forUpdate: true });
    if (!trade) throw new TradeError('not_found');
    if (trade.status !== 'open') throw new TradeError('closed');
    return { trade, ...(await sideOf(db, trade, userId)) };
  }

  /** Положить вещь из инвентаря своего слайма (quantity — сколько из стопки). */
  async function put(userId, tradeId, itemId, quantity) {
    return database.transaction(async (db) => {
      const { trade, side, me } = await editable(db, tradeId, userId);
      if (trade.remote) throw new TradeError('remote_only');
      const { rows } = await db.query(
        "SELECT * FROM items WHERE id = $1 AND container_type = 'slime' AND container_id = $2 FOR UPDATE",
        [itemId, me.id]
      );
      const item = rows[0];
      if (!item) throw new TradeError('no_item');
      if (item.equipped_slot) throw new TradeError('equipped');
      const q = Math.max(1, Math.min(Number(item.quantity), Number(quantity) || Number(item.quantity)));
      await repo.moveItem(db, item, q, repo.SIDE_CONTAINER[side], trade.id);
      await repo.setOk(db, trade.id, { a: false, b: false }); // состав изменился — подтверждения снимаются
      return trade;
    });
  }

  /** Положить вдохновение из запаса рода. */
  async function putInspiration(userId, tradeId, typeKey) {
    if (!INSPIRATION_ITEMS[typeKey]) throw new TradeError('no_item');
    return database.transaction(async (db) => {
      const { trade, side, house } = await editable(db, tradeId, userId);
      const { rows } = await db.query(
        'SELECT * FROM items WHERE container_type = $1 AND container_id = $2 AND type_key = $3 FOR UPDATE',
        [INSPIRATION.stockContainer, house.id, typeKey]
      );
      if (!rows[0]) throw new TradeError('no_item');
      await repo.moveItem(db, rows[0], 1, repo.SIDE_CONTAINER[side], trade.id);
      await repo.setOk(db, trade.id, { a: false, b: false });
      return trade;
    });
  }

  /**
   * Положить монеты из казны рода (GDD §4.4.1): только на одной клетке, как вещи; получатель —
   * в свою казну. Монеты одного металла в сделке — одной строкой.
   */
  async function putCoins(userId, tradeId, coin, n) {
    if (!treasury.isCoin(coin) || !(n > 0)) throw new TradeError('no_item');
    return database.transaction(async (db) => {
      const { trade, side, house } = await editable(db, tradeId, userId);
      if (trade.remote) throw new TradeError('remote_only');
      if (!(await treasury.take(db, house.id, coin, n))) throw new TradeError('no_coins');
      const container = repo.SIDE_CONTAINER[side];
      const { rows: [row] } = await db.query('SELECT id FROM items WHERE container_type = $1 AND container_id = $2 AND type_key = $3 FOR UPDATE', [container, trade.id, coin]);
      if (row) await db.query('UPDATE items SET quantity = quantity + $2 WHERE id = $1', [row.id, n]);
      else await db.query('INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ($1, $2, $3, $4)', [coin, n, container, trade.id]);
      await repo.setOk(db, trade.id, { a: false, b: false });
      return trade;
    });
  }

  /** Вернуть вещь владельцу (в инвентарь; вдохновение и монеты — в казну рода). */
  async function returnItem(db, item, slime) {
    await repo.deliver(db, item, { slimeId: slime.id, houseId: slime.house_id });
  }

  /** Забрать свою вещь обратно из сделки. */
  async function takeBack(userId, tradeId, escrowItemId) {
    return database.transaction(async (db) => {
      const { trade, side, me } = await editable(db, tradeId, userId);
      const item = (await repo.listSide(db, trade.id, side)).find((i) => String(i.id) === String(escrowItemId));
      if (!item) throw new TradeError('no_item');
      await returnItem(db, item, me);
      await repo.setOk(db, trade.id, { a: false, b: false });
      return trade;
    });
  }

  /** Вещи помещаются в инвентарь получателя? */
  function fits(inventory, incoming, limits) {
    const inv = inventory.map((i) => ({ type_key: i.type_key, quantity: i.quantity }));
    for (const it of incoming.filter((i) => !i.type_key.startsWith('inspiration_') && !treasury.isCoin(i.type_key))) {
      if (gathering.inventoryFits(inv, it.type_key, it.quantity, limits)) return false;
      inv.push({ type_key: it.type_key, quantity: it.quantity });
    }
    return true;
  }

  /**
   * Подтвердить. Когда подтвердили обе стороны — сделка проходит.
   * @returns {{ done: boolean, trade }}
   */
  async function confirm(userId, tradeId) {
    return database.transaction(async (db) => {
      const { trade, side, me, other } = await editable(db, tradeId, userId);
      const ok = { a: trade.a_ok, b: trade.b_ok, [side]: true };
      if (!(ok.a && ok.b)) {
        await repo.setOk(db, trade.id, ok);
        await message(db, other, 'trade.other_confirmed', { name: me.name }, trade.id);
        return { done: false, trade };
      }
      const a = side === 'a' ? me : other;
      const b = side === 'a' ? other : me;
      if (!trade.remote && (a.q !== b.q || a.r !== b.r)) throw new TradeError('not_here');
      if (!trade.remote && (a.state === 'dead' || b.state === 'dead')) throw new TradeError('dead');
      const fromA = await repo.listSide(db, trade.id, 'a');
      const fromB = await repo.listSide(db, trade.id, 'b');
      if (!fits(await items.listInventory(db, b.id), fromA, await items.inventoryLimits(db, b.id))
        || !fits(await items.listInventory(db, a.id), fromB, await items.inventoryLimits(db, a.id))) {
        await repo.setOk(db, trade.id, { a: false, b: false });
        throw new TradeError('no_room');
      }
      for (const it of fromA) await repo.deliver(db, it, { slimeId: b.id, houseId: b.house_id });
      for (const it of fromB) await repo.deliver(db, it, { slimeId: a.id, houseId: a.house_id });
      await repo.setOk(db, trade.id, { a: true, b: true });
      await repo.close(db, trade.id, 'done', clock.now());
      const summary = (list) => list.map((i) => ({ item: i.type_key, quantity: i.quantity }));
      for (const [s, gave, got] of [[a, fromA, fromB], [b, fromB, fromA]]) {
        const owner = await players.getSlimeOwner(db, s.id);
        await events.addJournalEntry(db, {
          houseId: owner.house_id, slimeId: s.id, type: 'trade.done',
          params: { with: s.id === a.id ? b.name : a.name, gave: summary(gave), got: summary(got) }
        });
      }
      await message(db, other, 'trade.done', { name: me.name }, null);
      return { done: true, trade };
    });
  }

  /** Закрыть сделку и вернуть всем их вещи. */
  async function closeAndReturn(db, trade, status) {
    const a = await players.getSlime(db, trade.a_slime_id);
    const b = await players.getSlime(db, trade.b_slime_id);
    for (const it of await repo.listSide(db, trade.id, 'a')) await returnItem(db, it, a);
    for (const it of await repo.listSide(db, trade.id, 'b')) await returnItem(db, it, b);
    await repo.close(db, trade.id, status, clock.now());
    return { a, b };
  }

  async function cancel(userId, tradeId) {
    return database.transaction(async (db) => {
      const { trade, me, other } = await editable(db, tradeId, userId);
      await closeAndReturn(db, trade, 'cancelled');
      await message(db, other, 'trade.cancelled', { name: me.name }, null);
      return true;
    });
  }

  /** Обработчик `trade.expire`: открытая слишком долго сделка закрывается, вещи возвращаются. */
  async function handleExpireEvent(db, event) {
    const trade = await repo.getTrade(db, event.payload.tradeId, { forUpdate: true });
    if (!trade || trade.status !== 'open') return 'stale';
    const { a, b } = await closeAndReturn(db, trade, 'expired');
    await message(db, a, 'trade.expired', { name: b.name }, null);
    await message(db, b, 'trade.expired', { name: a.name }, null);
    return 'done';
  }

  /** Всё о сделке для экрана. */
  async function view(userId, tradeId) {
    const trade = await repo.getTrade(database, tradeId);
    if (!trade) throw new TradeError('not_found');
    const s = await sideOf(database, trade, userId);
    const otherSide = s.side === 'a' ? 'b' : 'a';
    return {
      trade, ...s,
      mine: await repo.listSide(database, trade.id, s.side),
      theirs: await repo.listSide(database, trade.id, otherSide),
      myOk: trade[`${s.side}_ok`],
      theirOk: trade[`${otherSide}_ok`]
    };
  }

  /** Найти слайма по имени для обмена на расстоянии. */
  async function findSlimeByName(name) {
    const { rows } = await database.query('SELECT * FROM slimes WHERE lower(name) = lower($1)', [String(name).trim()]);
    return rows[0] || null;
  }

  return {
    open, put, putInspiration, putCoins, takeBack, confirm, cancel, view, findSlimeByName, handleExpireEvent,
    openTradeOf: (slimeId) => repo.openTradeOf(database, slimeId),
    EXPIRE_EVENT
  };
}

/** Может ли вещь из сумки идти в обмен (снаряжение, ресурсы, еда); монеты — из казны (GDD §4.4.1). */
function tradable(item) {
  return Boolean(ITEM_TYPES[item.type_key]) && !item.equipped_slot && !treasury.isCoin(item.type_key);
}

module.exports = { createTradeService, TradeError, EXPIRE_EVENT, tradable };
