'use strict';

// Цены переименований (GDD §4.2), медными монетами из казны рода; монеты уничтожаются.
const RENAME = Object.freeze({
  coin: 'coin_copper',
  free: 1,                  // столько первых имён слайма, рода и постройки — бесплатно
  slime: 5,
  house: 10,
  building: 5,              // название своей постройки (GDD §3.9.8); первое у каждой — бесплатно
  land: Object.freeze({ barony: 10, county: 25, duchy: 50, kingdom: 100 }) // владение по титулу — всегда платно
});

module.exports = { RENAME };
