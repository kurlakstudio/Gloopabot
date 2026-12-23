'use strict';

// Дорога домой (GDD §3.5.8): когда слайм в АФК и самоиграйке идёт спать и куда. Чистые правила.

const hex = require('./hex');
const needs = require('./needs');
const { AFK, BED } = require('../constants/afk');

/** Настройка «Где спать»: near | home | here (по умолчанию near). */
function sleepPlace(reactions) {
  const p = reactions?.sleepPlace?.action;
  return BED.places.includes(p) ? p : BED.places[0];
}

/** Дальше скольки клеток (по прямой) убежище не рассматривается; none — не ходит. */
function reachCells(place) {
  return { near: AFK.shelterMaxCells, home: Infinity, here: 0 }[place];
}

/**
 * Пора ли спать и где.
 * @param {object} w fatigue, here {q,r}, reactions, shelter {q, r, steps?, fatigue?}|null —
 *   steps и fatigue — длина пути в клетках и усталость на дорогу (нет — по прямой, без усталости)
 * @returns {{type:'move', to, toShelter:true}|{type:'sleep'}|null} null — спать рано
 */
function bedAction({ fatigue, here, shelter, reactions }) {
  const tired = Number(fatigue);
  const place = sleepPlace(reactions);
  const cells = shelter ? hex.distance(here, shelter) : 0;
  const go = { type: 'move', to: shelter && { q: shelter.q, r: shelter.r }, toShelter: true };
  if (shelter && cells > 0 && cells <= reachCells(place)) {
    if (needs.isExhausted(tired)) return (shelter.steps ?? cells) <= BED.lastStrengthCells ? go : { type: 'sleep' };
    const at = AFK.sleepAtFatigue - Number(shelter.fatigue || 0);
    if (at >= BED.minSleepAt) return tired >= at ? go : null;
  }
  return tired >= AFK.sleepAtFatigue ? { type: 'sleep' } : null;
}

module.exports = { sleepPlace, reachCells, bedAction };
