'use strict';

const events = require('../repositories/events');

// Живое обновление (GDD §13.8): один LISTEN house_events на процесс, подписчики — по роду.
// Воркер и сервисы шлют NOTIFY из events.addJournalEntry / enqueueMessage.

function createHouseEvents({ database, log = console }) {
  const subscribers = new Map(); // houseId → Set<fn(event)>
  let listener = null;

  function dispatch(payload) {
    let event;
    try { event = JSON.parse(payload); } catch { return; }
    const set = subscribers.get(Number(event.houseId));
    if (!set) return;
    for (const fn of set) {
      try { fn(event); } catch (err) { log.error('[WEB] подписчик SSE:', err.message); }
    }
  }

  return {
    /** Начать слушать БД (один раз на процесс). */
    start() {
      if (!listener) listener = database.listen(events.HOUSE_EVENTS_CHANNEL, dispatch, { log });
      return listener.ready;
    },
    /** @returns {() => void} отписка */
    subscribe(houseId, fn) {
      const id = Number(houseId);
      if (!subscribers.has(id)) subscribers.set(id, new Set());
      subscribers.get(id).add(fn);
      return () => {
        const set = subscribers.get(id);
        if (!set) return;
        set.delete(fn);
        if (!set.size) subscribers.delete(id);
      };
    },
    subscriberCount(houseId) { return subscribers.get(Number(houseId))?.size || 0; },
    async stop() {
      if (listener) await listener.close();
      listener = null;
      subscribers.clear();
    }
  };
}

module.exports = { createHouseEvents };
