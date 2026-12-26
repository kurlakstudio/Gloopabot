'use strict';

// Характер слайма (GDD §3.5.7). Чистые правила.

const { TEMPERAMENT_KEYS } = require('../constants/autoplay');

/** Другой случайный характер — травяной чай; не заданный считается Обжорой, как везде. @returns {string} */
function anotherTemperament(rng, current) {
  const others = TEMPERAMENT_KEYS.filter((k) => k !== (current || 'glutton'));
  return others[Math.min(others.length - 1, Math.floor(rng.next() * others.length))];
}

module.exports = { anotherTemperament };
