'use strict';

// Вдохновение (GDD §7.1, §3.2; техдизайн слоя 5): пробное, активация из запаса рода, конец срока
// с напоминанием и автопродлением, покупка за Stars и возврат, новый слайм.

const players = require('../repositories/players');
const events = require('../repositories/events');
const repo = require('../repositories/inspiration');
const world = require('../repositories/world');
const insp = require('../sim/inspiration');
const { INSPIRATION_ITEMS, INSPIRATION } = require('../constants/inspiration');

const END_EVENT = 'slime.inspiration_end';
const WARN_EVENT = 'slime.inspiration_warn';

class InspirationError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // not_found | no_item | unknown_item | threshold
    this.details = details;
  }
}

function createInspirationService({ database, clock }) {
  async function notify(db, slime, key, params = {}) {
    const owner = await players.getSlimeOwner(db, slime.id);
    await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: key, params });
    await events.enqueueMessage(db, {
      chatId: owner.user_id,
      payload: { key, slimeId: slime.id, params: { name: slime.name, ...params }, buttons: [{ key: 'inspiration.btn_open', data: 'i:new' }] }
    });
  }

  /** Снять плановые события срока слайма и поставить по новому концу. */
  async function scheduleEnd(db, slimeId, until) {
    await db.query(
      `UPDATE scheduled_events SET status = 'cancelled'
        WHERE type IN ($1, $2) AND status = 'pending' AND (payload->>'slimeId')::int = $3`,
      [END_EVENT, WARN_EVENT, slimeId]
    );
    await events.scheduleEvent(db, { type: END_EVENT, dueAt: until, payload: { slimeId } });
    const warn = insp.warnAt(until, clock.now());
    if (warn) await events.scheduleEvent(db, { type: WARN_EVENT, dueAt: warn, payload: { slimeId } });
  }

  /** Продлить срок слайма на days (в транзакции; предмет уже снят). */
  async function extend(db, slime, { userId, source, typeKey, days }) {
    const now = clock.now();
    const startsAt = insp.isActive(slime, now) && slime.inspired_until ? new Date(slime.inspired_until) : now;
    const until = insp.extendUntil(slime.inspired_until, now, days);
    // Источник срока: предмет перекрывает пробное (для порога нового слайма важен предмет).
    await repo.setInspiration(db, slime.id, until, source === 'trial' ? 'trial' : 'item');
    await repo.addActivation(db, { slimeId: slime.id, userId, source, typeKey, startsAt, endsAt: until });
    await scheduleEnd(db, slime.id, until);
    return until;
  }

  /** Пробное вдохновение первому слайму — один раз на игрока (в транзакции регистрации). */
  async function grantTrial(db, userId, slime) {
    const user = await players.getUser(db, userId);
    if (!user || user.trial_used_at) return null;
    await repo.markTrialUsed(db, userId, clock.now());
    return extend(db, slime, { userId, source: 'trial', typeKey: null, days: INSPIRATION.trialDays });
  }

  /**
   * Активировать предмет из запаса рода на слайме игрока.
   * @returns {Date} новый конец срока
   */
  async function activate(userId, slimeId, typeKey) {
    const item = INSPIRATION_ITEMS[typeKey];
    if (!item) throw new InspirationError('unknown_item');
    return database.transaction(async (db) => {
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      const house = await players.getHouseByUser(db, userId);
      if (!slime || !house || slime.house_id !== house.id) throw new InspirationError('not_found');
      if (!(await repo.takeStock(db, house.id, typeKey, 1))) throw new InspirationError('no_item');
      const until = await extend(db, slime, { userId, source: 'item', typeKey, days: item.days });
      await events.addJournalEntry(db, { houseId: house.id, slimeId, type: 'inspiration.activated', params: { item: typeKey } });
      return until;
    });
  }

  async function setAutoRenew(userId, slimeId, on) {
    return database.transaction(async (db) => {
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      const house = await players.getHouseByUser(db, userId);
      if (!slime || !house || slime.house_id !== house.id) throw new InspirationError('not_found');
      await repo.setAutoRenew(db, slimeId, on);
      return on;
    });
  }

  /** Событие конца срока: автопродление из запаса или выключение АФК. */
  async function handleEndEvent(db, event) {
    const now = clock.now();
    const slime = await players.getSlime(db, event.payload.slimeId, { forUpdate: true });
    if (!slime || insp.isActive(slime, now)) return 'stale';
    const owner = await players.getSlimeOwner(db, slime.id);
    if (slime.auto_renew) {
      const typeKey = insp.pickAutoRenewItem(await repo.listStock(db, owner.house_id));
      if (typeKey && await repo.takeStock(db, owner.house_id, typeKey, 1)) {
        await extend(db, slime, { userId: owner.user_id, source: 'auto', typeKey, days: INSPIRATION_ITEMS[typeKey].days });
        await notify(db, slime, 'inspiration.renewed', { days: INSPIRATION_ITEMS[typeKey].days });
        return 'renewed';
      }
    }
    // Текущее занятие доделывается: АФК просто не берёт новых (как ручное выключение).
    if (slime.afk) await players.setAfk(db, slime.id, false);
    await notify(db, slime, 'inspiration.ended');
    return 'ended';
  }

  /** Напоминание о конце срока — если автопродление само не сработает. */
  async function handleWarnEvent(db, event) {
    const slime = await players.getSlime(db, event.payload.slimeId);
    if (!slime || !insp.isActive(slime, clock.now()) || insp.testMode()) return 'stale';
    const owner = await players.getSlimeOwner(db, slime.id);
    if (slime.auto_renew && insp.pickAutoRenewItem(await repo.listStock(db, owner.house_id))) return 'auto';
    const hours = Math.max(1, Math.round((new Date(slime.inspired_until) - clock.now()) / insp.HOUR));
    await notify(db, slime, 'inspiration.warn', { hours });
    return 'warned';
  }

  // ── Покупка за Stars ─────────────────────────────────────────────────────────

  /** Платёж принят: запись + предмет в запас рода. @returns {boolean} выдан ли (false — повтор) */
  async function grantPurchase({ userId, typeKey, amount, currency, chargeId }) {
    if (!INSPIRATION_ITEMS[typeKey]) throw new InspirationError('unknown_item');
    return database.transaction(async (db) => {
      const fresh = await repo.insertPayment(db, { userId, product: typeKey, quantity: 1, amount, currency, chargeId });
      if (!fresh) return false;
      const house = await players.getHouseByUser(db, userId);
      if (!house) throw new InspirationError('not_found');
      await repo.addStock(db, house.id, typeKey, 1);
      await events.addJournalEntry(db, { houseId: house.id, type: 'inspiration.bought', params: { item: typeKey, amount } });
      return true;
    });
  }

  /**
   * Возврат: только если купленный предмет ещё в запасе. refundFn — вызов Telegram API
   * (внутри транзакции: при ошибке API предмет не снимается).
   * @returns {{ ok: boolean, reason?: string, userId?: number }}
   */
  async function refund(chargeId, userId, refundFn) {
    return database.transaction(async (db) => {
      const payment = await repo.getPayment(db, chargeId, { forUpdate: true });
      if (!payment || String(payment.user_id) !== String(userId)) return { ok: false, reason: 'not_found' };
      if (payment.status !== 'paid') return { ok: false, reason: 'already' };
      const house = await players.getHouseByUser(db, payment.user_id);
      if (!house || !(await repo.takeStock(db, house.id, payment.product, payment.quantity))) {
        return { ok: false, reason: 'activated' };
      }
      await refundFn();
      await repo.markRefunded(db, chargeId, clock.now());
      await events.addJournalEntry(db, { houseId: house.id, type: 'inspiration.refunded', params: { item: payment.product } });
      return { ok: true, userId: Number(payment.user_id) };
    });
  }

  /** Выдать предметы (админ-команда для теста цепочки). */
  async function give(userId, typeKey, quantity) {
    if (!INSPIRATION_ITEMS[typeKey]) throw new InspirationError('unknown_item');
    return database.transaction(async (db) => {
      const house = await players.getHouseByUser(db, userId);
      if (!house) throw new InspirationError('not_found');
      await repo.addStock(db, house.id, typeKey, quantity);
      return true;
    });
  }

  // ── Новый слайм ──────────────────────────────────────────────────────────────

  /** Порог нового слайма для рода (GDD §3.2). */
  async function nextSlimeStatus(db, houseId) {
    const slimes = await players.listSlimesOfHouse(db, houseId);
    const last = slimes[slimes.length - 1];
    const lastMastered = last ? await repo.countMastered(db, last.id) : 0;
    return insp.nextSlimeStatus({ slimes, lastMastered, now: clock.now() });
  }

  /**
   * Создать следующего слайма рода, если порог выполнен; он становится выбранным.
   * @param {function} nameFn (db) → уникальное имя
   */
  async function createNextSlime(userId, nameFn) {
    return database.transaction(async (db) => {
      const house = await players.getHouseByUser(db, userId);
      if (!house) throw new InspirationError('not_found');
      await db.query('SELECT id FROM houses WHERE id = $1 FOR UPDATE', [house.id]); // два нажатия — один слайм
      const status = await nextSlimeStatus(db, house.id);
      if (status.full) throw new InspirationError('full', status); // предел рода (GDD §3.1)
      if (!status.ok) throw new InspirationError('threshold', status);
      const spawn = await world.getRandomSpawnCell(db);
      const slime = await players.createSlime(db, { houseId: house.id, name: await nameFn(db), q: spawn.q, r: spawn.r });
      await players.setSelectedSlime(db, userId, slime.id);
      await require('./worldFeedService').onNewSlime(db, slime); // летопись: пополнение в роду
      return slime;
    });
  }

  return {
    grantTrial, activate, setAutoRenew, handleEndEvent, handleWarnEvent, grantPurchase, refund, give,
    nextSlimeStatus, createNextSlime, END_EVENT, WARN_EVENT
  };
}

module.exports = { createInspirationService, InspirationError, END_EVENT, WARN_EVENT };
