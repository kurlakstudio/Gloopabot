'use strict';

// Бой по раундам (GDD §3.12; техдизайн слоя 2, §8). Чистые правила, без БД.

const { MONSTERS, COMBAT } = require('../constants/monsters');
const worldSim = require('./world');

/** Монстры, которые водятся на клетке. */
/** Монстры клетки; now — для миграций дичи по сезону (GDD §3.11.3). */
function monstersAt({ terrain, isStarterZone, regionKey, now = null }) {
  const fx = now ? worldSim.effectsAt(now) : null;
  return Object.keys(MONSTERS).filter((k) => {
    const w = MONSTERS[k].where;
    if (fx && !fx.monsterHere(k, regionKey)) return false;
    if (!w.terrains.includes(terrain)) return false;
    if (w.outsideStarter && isStarterZone) return false;
    if (w.region && w.region !== regionKey) return false;
    return true;
  });
}

/** Результат пары действий: множитель для атакующего a против защищающегося b. */
function matchupMultiplier(a, b) {
  if (COMBAT.beats[a] === b) return COMBAT.winMultiplier;
  if (COMBAT.beats[b] === a) return COMBAT.loseMultiplier;
  return 1;
}

/** Выбор монстра: повадка с шансом habitChance, иначе случайное действие. */
function monsterAction(rng, monsterKey) {
  if (rng.next() < COMBAT.habitChance) return MONSTERS[monsterKey].habit;
  return COMBAT.actions[Math.floor(rng.next() * COMBAT.actions.length)];
}

/** Нет выносливости — доступна только защита. */
function affordableAction(action, stamina) {
  return stamina >= COMBAT.staminaCost[action] ? action : 'block';
}

/**
 * Один раунд.
 * @param {object} p
 * @param {{action, practice, weaponBonus, armor, stamina}} p.slime
 * @param {{key, action}} p.monster
 * @returns {{slimeAction, monsterAction, damageToMonster, damageToSlime, staminaSpent}}
 */
function resolveRound({ slime, monster }) {
  const m = MONSTERS[monster.key];
  const slimeAction = affordableAction(slime.action, slime.stamina);
  const toMonster = (COMBAT.baseDamage + slime.practice / COMBAT.practicePerDamage + (slime.weaponBonus || 0))
    * matchupMultiplier(slimeAction, monster.action) - m.armor;
  const toSlime = m.damage * matchupMultiplier(monster.action, slimeAction) - (slime.armor || 0);
  return {
    slimeAction,
    monsterAction: monster.action,
    damageToMonster: Math.max(1, Math.round(toMonster)),
    damageToSlime: Math.max(1, Math.round(toSlime)),
    staminaSpent: COMBAT.staminaCost[slimeAction]
  };
}

/** Удачно ли бегство. */
function tryFlee(rng) {
  return rng.next() < COMBAT.fleeChance;
}

/** Добыча с побеждённого монстра. */
function rollLoot(rng, monsterKey) {
  return MONSTERS[monsterKey].loot.map((l) => ({
    typeKey: l.item,
    quantity: l.min + Math.floor(rng.next() * (l.max - l.min + 1))
  }));
}

module.exports = { monstersAt, matchupMultiplier, monsterAction, affordableAction, resolveRound, tryFlee, rollLoot };
