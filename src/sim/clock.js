'use strict';

// Внедряемые часы (GDD §13.2): весь код берёт время отсюда, тесты его «проматывают».

const systemClock = Object.freeze({
  now: () => new Date()
});

function createFakeClock(start = '2026-01-01T00:00:00Z') {
  let current = new Date(start).getTime();
  return {
    now: () => new Date(current),
    advance(ms) { current += ms; },
    set(date) { current = new Date(date).getTime(); }
  };
}

module.exports = { systemClock, createFakeClock };
