'use strict';

// Бой слайма со слаймом (GDD §3.12, §6.3; техдизайн слоя 8, §4). Те же правила, что с монстром:
// треугольник натиск > блок > плевок > натиск, урон от практики и оружия, броня снижает урон.

const { COMBAT } = require('../constants/monsters');
const { matchupMultiplier, affordableAction, staminaSpent } = require('./combat');

/** Урон стороны x по стороне y. */
function damage(x, xAction, y, yAction) {
  const raw = (COMBAT.baseDamage + x.practice / COMBAT.practicePerDamage + (x.weaponBonus || 0))
    * matchupMultiplier(xAction, yAction) - (y.armor || 0);
  return Math.max(1, Math.round(raw));
}

/**
 * Раунд. a, b — { action, practice, weaponBonus, armor, stamina }; flee — ход «бежать»:
 * бегущий не бьёт (успех бегства решает вызывающий).
 * @returns {{ aAction, bAction, toA, toB, aSpent, bSpent }}
 */
function resolvePvpRound(a, b) {
  const aAction = a.action === 'flee' ? 'flee' : affordableAction(a.action, a.stamina);
  const bAction = b.action === 'flee' ? 'flee' : affordableAction(b.action, b.stamina);
  const asIfA = aAction === 'flee' ? 'block' : aAction;
  const asIfB = bAction === 'flee' ? 'block' : bAction;
  return {
    aAction,
    bAction,
    toB: aAction === 'flee' ? 0 : damage(a, asIfA, b, asIfB),
    toA: bAction === 'flee' ? 0 : damage(b, asIfB, a, asIfA),
    aSpent: aAction === 'flee' ? 0 : staminaSpent(aAction, a.stamina),
    bSpent: bAction === 'flee' ? 0 : staminaSpent(bAction, b.stamina)
  };
}

/** Ход АФК: бьёт то, что сильнее прошлого хода соперника; в первом раунде — блок. */
function autoAction(opponentLast) {
  if (!opponentLast || opponentLast === 'flee') return 'block';
  return Object.keys(COMBAT.beats).find((x) => COMBAT.beats[x] === opponentLast) || 'block';
}

/** Доля переносимого груза, которую проигравший отдаёт победителю. */
const LOOT_SHARE = 0.3;
const OUTLAW_DAYS = 3;
const BANDITRY = Object.freeze({ share: 0.1, minutes: 30 });
/** Защита после бегства (GDD §6.3.1): сбежавший из ПК столько секунд (реальных) не нападает и не атакуем. */
const FLEE_PROTECTION_SECONDS = 60;

/**
 * Сколько секунд ещё длится защита после бегства (0 — нет).
 * @param {Date|string|null} fledUntil
 */
function fleeProtectionLeft(fledUntil, now) {
  if (!fledUntil) return 0;
  const ms = new Date(fledUntil).getTime() - new Date(now).getTime();
  return ms > 0 ? Math.ceil(ms / 1000) : 0;
}

module.exports = { resolvePvpRound, autoAction, fleeProtectionLeft, LOOT_SHARE, OUTLAW_DAYS, BANDITRY, FLEE_PROTECTION_SECONDS };
