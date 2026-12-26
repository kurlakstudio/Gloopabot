'use strict';

// Цены переименований (GDD §4.2), медными монетами из казны рода; монеты уничтожаются.
const RENAME = Object.freeze({
  coin: 'coin_copper',
  free: 1,                  // столько первых имён слайма и рода — бесплатно
  slime: 5,
  house: 10,
  land: Object.freeze({ barony: 10, county: 25, duchy: 50, kingdom: 100 }) // владение по титулу — всегда платно
});

module.exports = { RENAME };
