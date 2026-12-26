'use strict';

// Замок, цитадель, королевский дворец (GDD §3.9.3a): улучшение одной усадьбы рода и выкуп ничьей земли.
// Постройка остаётся усадьбой (kind = 'manor'), ступень — в её state.level; 1 — обычная усадьба.

const { WAR } = require('./war');

/** Ступень → вид стройки улучшения (он же — как усадьба называется и выглядит). */
const SEAT_KIND = Object.freeze({ 2: 'castle', 3: 'citadel', 4: 'royal_palace' });
/** Ступень → титул рода на единицу карты, где стоит усадьба. */
const SEAT_TITLE = Object.freeze({ 2: 'county', 3: 'duchy', 4: 'kingdom' });

/** Выкуп: цена — из казны, сгорает; holdDays — срок закрепления, как после войны (GDD §3.8.5). */
const BUYOUT = Object.freeze({ coin: 'coin_copper', price: 100, holdDays: WAR.holdDays });

module.exports = { SEAT_KIND, SEAT_TITLE, BUYOUT };
