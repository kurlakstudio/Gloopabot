'use strict';

// Бой по раундам (GDD §3.12; техдизайн слоя 2, §8). Чистые правила, без БД.

const { MONSTERS, COMBAT } = require('../constants/monsters');
const worldSim = require('./world');

/** Монстр загрязнения (GDD §3.9.9), а не дичь. */
const isPollution = (monster) => Boolean(MONSTERS[monster]?.pollution);

/**
 * Монстры клетки; now — для миграций дичи по сезону (GDD §3.11.3). pollution — { монстр: доля }:
 * там, где есть дичь, к ней добавляются монстры загрязнения (GDD §3.9.9) — для показа и «есть ли охота».
 */
function monstersAt({ pollution = null, ...cell }) {
  const pool = gameAt(cell);
  return pool.length && pollution ? [...pool, ...Object.keys(pollution).sort()] : pool;
}

/** Дичь клетки (без загрязнения). */
function gameAt({ terrain, isStarterZone, regionKey, now = null, town = false }) {
  if (town) return []; // в городе (клетка ратуши) зверей нет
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

/** Сил не хватает ни на одну атаку — остаётся только блок. */
function isTired(stamina) {
  return stamina < Math.min(COMBAT.staminaCost.melee, COMBAT.staminaCost.ranged);
}

/** Сколько ⚡ тратит ход; отрицательное — возвращает: блок без сил бесплатный и даёт передышку (GDD §3.12.2). */
function staminaSpent(action, stamina) {
  return action === 'block' && isTired(stamina) ? -COMBAT.tiredBlockRestore : COMBAT.staminaCost[action];
}

/**
 * Один раунд.
 * @param {object} p
 * @param {{action, practice, weaponBonus, armor, stamina}} p.slime
 * @param {{key, action}} p.monster
 * @returns {{slimeAction, monsterAction, damageToMonster, damageToSlime, staminaSpent, wanted?}}
 *   wanted — выбранный ход, если на него не хватило выносливости и слайм ушёл в блок.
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
    damageToSlime: m.damage > 0 ? Math.max(1, Math.round(toSlime)) : 0, // пень (урон 0) не бьёт вовсе
    staminaSpent: staminaSpent(slimeAction, slime.stamina),
    ...(slimeAction !== slime.action ? { wanted: slime.action } : {})
  };
}

/** Шанс бегства по практике навыка «Бегство»: 50 % + 1 п. п. за 10 практики, не выше 80 % (GDD §3.12.3). */
function fleeChance(practice = 0) {
  const bonus = Math.max(0, Number(practice) || 0) / COMBAT.fleePracticePerPoint / 100;
  return Math.min(COMBAT.fleeChanceMax, COMBAT.fleeChance + bonus);
}

/** Удачно ли бегство (practice — практика навыка «Бегство»). */
function tryFlee(rng, practice = 0) {
  return rng.next() < fleeChance(practice);
}

/**
 * Встреча на охоте: случайный монстр по весу редкости (монетный голем — редкий). pollution —
 * { монстр: доля встреч вместо дичи } (GDD §3.9.9); вместе не больше 100 %, лишнее — поровну от долей.
 */
function pickMonster(rng, pool, pollution = null) {
  const dirt = Object.entries(pollution || {}).sort(([a], [b]) => (a < b ? -1 : 1));
  if (dirt.length) {
    let roll = rng.next() * Math.max(1, dirt.reduce((s, [, share]) => s + share, 0));
    for (const [monster, share] of dirt) {
      if (roll < share) return monster;
      roll -= share;
    }
  }
  const total = pool.reduce((s, k) => s + (MONSTERS[k].rarity ?? 1), 0);
  let x = rng.next() * total;
  for (const k of pool) {
    x -= MONSTERS[k].rarity ?? 1;
    if (x < 0) return k;
  }
  return pool[pool.length - 1];
}

/** Добыча с побеждённого монстра. */
function rollLoot(rng, monsterKey, table = MONSTERS[monsterKey].loot) {
  return table.map((l) => ({
    typeKey: l.item,
    quantity: l.min + Math.floor(rng.next() * (l.max - l.min + 1))
  }));
}

module.exports = { isPollution, pickMonster, monstersAt, gameAt, matchupMultiplier, monsterAction, affordableAction, isTired, staminaSpent, resolveRound, tryFlee, fleeChance, rollLoot };
