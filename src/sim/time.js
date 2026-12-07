'use strict';

// Перевод игровых минут в реальные миллисекунды и обратно (с ускорением SIM_TIME_SCALE для dev).

const { SIM_TIME_SCALE } = require('../constants/sim');

const MINUTE_MS = 60 * 1000;

function minutesToMs(minutes) {
  return Math.round((minutes * MINUTE_MS) / SIM_TIME_SCALE);
}

function msToMinutes(ms) {
  return (ms * SIM_TIME_SCALE) / MINUTE_MS;
}

/** Игровых минут между двумя моментами. */
function minutesBetween(from, to) {
  return msToMinutes(new Date(to).getTime() - new Date(from).getTime());
}

module.exports = { minutesToMs, msToMinutes, minutesBetween };
