'use strict';

// Колокол рода (GDD §3.5.11): чистые правила — кого можно позвать и что делает позванный.

const { AFK } = require('../constants/afk');
const { BELL } = require('../constants/bell');

const MINUTE = 60 * 1000;

/** Действующий зов слайма { q, r, waitUntil } или null (не звали, не успел, отстоял своё). */
function callOf(slime, now) {
  if (!slime?.bell_until || new Date(slime.bell_until) <= now) return null;
  if (slime.bell_wait_until && new Date(slime.bell_wait_until) <= now) return null;
  return { q: Number(slime.bell_q), r: Number(slime.bell_r), waitUntil: slime.bell_wait_until ? new Date(slime.bell_wait_until) : null };
}

/** Позванный: не на месте — идёт, на месте — ждёт. arrived — только что пришёл (срок ожидания ещё не начат). */
function callAction(call, here, now) {
  if (call.q !== Number(here.q) || call.r !== Number(here.r)) return { action: { type: 'move', to: { q: call.q, r: call.r } } };
  const left = call.waitUntil ? (call.waitUntil.getTime() - new Date(now).getTime()) / MINUTE : BELL.waitMinutes;
  return { action: { type: 'wait', minutes: Math.max(1, Math.min(AFK.idleRecheckMinutes, Math.ceil(left))) }, arrived: !call.waitUntil };
}

/** Почему колокол не для этого слайма: dead | hold | busy (занят по приказу игрока); null — пойдёт. */
function refusal(slime) {
  if (slime.state === 'dead') return 'dead';
  if (slime.hold) return 'hold';
  if (slime.activity && !slime.afk && !slime.autoplay_since) return 'busy';
  return null;
}

/** Когда можно звонить снова; null — уже можно. */
function readyAt(rungAt, now) {
  if (!rungAt) return null;
  const at = new Date(new Date(rungAt).getTime() + BELL.cooldownHours * 60 * MINUTE);
  return at > now ? at : null;
}

module.exports = { callOf, callAction, refusal, readyAt };
