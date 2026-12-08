'use strict';

// Метки «Идти к…» (GDD §15.5). Стартовые значения.
const WAYPOINTS = Object.freeze({
  skill: 'travel',       // ставить и убирать — с освоенным «Странствием»
  base: 3,
  perPractice: 1 / 100,  // +1 за каждые 100 практики
  max: 10,
  recent: 6,             // последние клетки, куда слайм приходил, — на выбор
  nameMax: 24            // имя метки, которое даёт игрок
});

module.exports = { WAYPOINTS };
