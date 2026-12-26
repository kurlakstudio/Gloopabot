'use strict';

// Сезоны, погода и запасы (GDD §3.6.1, §3.11; техдизайн слоя 6, §2–§3). Чистые функции от
// времени: сезон и погода одинаковы для всех и не хранятся — глобального тика нет.

const { createRng } = require('./rng');
const {
  SEASONS, YEAR, SEASON_EFFECTS, MIGRATIONS, MIGRATING_MONSTERS, MONSTER_MIGRATIONS,
  WEATHER_SEGMENTS, WEATHER_WEIGHTS, WEATHER_EFFECTS, RESERVE_PER_CELL, RESERVE_BOOST, RAID_BOSS_OF, RAID, GAME, SCARCITY, RESERVE_WARN_SHARE
} = require('../constants/world');
const { GATHERABLES } = require('../constants/gathering');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const SEASON_MS = YEAR.seasonDays * DAY;
const WEATHER_SEED = 0x5EA50;

function yearStart() {
  return new Date(YEAR.start).getTime();
}

/** Номер сезона от начала мира (может быть отрицательным до старта). */
function seasonIndex(date) {
  return Math.floor((new Date(date).getTime() - yearStart()) / SEASON_MS);
}

/** Сезон на момент date: { key, index, startsAt, endsAt, year }. */
function seasonAt(date) {
  const index = seasonIndex(date);
  const key = SEASONS[((index % 4) + 4) % 4];
  const startsAt = new Date(yearStart() + index * SEASON_MS);
  return { key, index, year: Math.floor(index / 4) + 1, startsAt, endsAt: new Date(startsAt.getTime() + SEASON_MS) };
}

/** Начало следующего сезона после date. */
function nextSeasonStart(date) {
  return seasonAt(date).endsAt;
}

/** Местные сутки (МСК) — номер дня от начала мира и его начало. */
function dayOf(date) {
  const day = Math.floor((new Date(date).getTime() - yearStart()) / DAY);
  return { day, startsAt: yearStart() + day * DAY };
}

/** Отрезки погоды суток: [{ from, to, weather }]. */
function weatherDay(day) {
  const startsAt = yearStart() + day * DAY;
  const rng = createRng((WEATHER_SEED ^ Math.imul(day + 1, 2654435761)) >>> 0);
  const parts = rng.pick(WEATHER_SEGMENTS);
  const len = DAY / parts;
  const season = seasonAt(startsAt).key;
  const out = [];
  for (let i = 0; i < parts; i++) {
    out.push({ from: new Date(startsAt + i * len), to: new Date(startsAt + (i + 1) * len), weather: rng.weighted(WEATHER_WEIGHTS[season]) });
  }
  return out;
}

/** Погода на момент date: { key, from, to }. */
function weatherAt(date) {
  const t = new Date(date).getTime();
  const seg = weatherDay(dayOf(date).day).find((s) => t >= s.from.getTime() && t < s.to.getTime());
  return { key: seg.weather, from: seg.from, to: seg.to };
}

/** Прогноз: следующие n отрезков погоды после текущего и следующий сезон. */
function forecast(date, n = 3) {
  const t = new Date(date).getTime();
  const { day } = dayOf(date);
  const segs = [...weatherDay(day), ...weatherDay(day + 1)].filter((s) => s.to.getTime() > t);
  const season = seasonAt(date);
  return {
    now: segs[0],
    next: segs.slice(1, 1 + n),
    season,
    nextSeason: { key: SEASONS[(((season.index + 1) % 4) + 4) % 4], startsAt: season.endsAt }
  };
}

/** Эффекты сезона и погоды на момент date. */
function effectsAt(date) {
  const season = seasonAt(date).key;
  const weather = weatherAt(date).key;
  const s = SEASON_EFFECTS[season];
  const w = WEATHER_EFFECTS[weather];
  return {
    season,
    weather,
    stepMultiplier: s.step * w.step,
    gatherMultiplier: w.gather,
    fatigueMultiplier: s.fatigue * w.fatigue,
    flooded: s.flooded,
    yieldMultiplier: (resource) => s.yield[resource] || 1,
    inSeason: (resource) => !s.unavailable.includes(resource),
    /** Водится ли монстр в регионе в этот сезон (миграции дичи). */
    monsterHere: (monster, regionKey) => !MIGRATING_MONSTERS.includes(monster) || (MONSTER_MIGRATIONS[monster] || MIGRATIONS)[season].includes(regionKey)
  };
}

/**
 * Ландшафт для перемещения с учётом сезона: затопленная клетка проходима, но шаг на неё вдвое
 * дольше (`<ландшафт>_flooded`). Полностью закрывать клетки сезоном нельзя — там постройки.
 * @param {function} terrainAt (q, r) → ландшафт
 */
function seasonalTerrain(terrainAt, flooded) {
  if (!flooded.length) return terrainAt;
  return (q, r) => {
    const t = terrainAt(q, r);
    return flooded.includes(t) ? `${t}_flooded` : t;
  };
}

/** Добыча с сезонным множителем (дробная часть — шансом). */
function seasonalYield(quantity, multiplier, random) {
  const raw = quantity * multiplier;
  const whole = Math.floor(raw);
  return whole + (random() < raw - whole ? 1 : 0);
}

// ── Запасы ────────────────────────────────────────────────────────────────────

/**
 * Максимальный запас ресурса на территории по числу клеток каждого ландшафта; terrainCounts.spoiled —
 * { ресурс: клеток, где он уничтожен } (GDD §3.9.9). boosted — стоит добывающая постройка ресурса: запас ×2 (GDD §3.9.4).
 */
function reserveMax(resource, terrainCounts, boosted = false) {
  const g = resource === GAME.resource ? GAME : GATHERABLES[resource];
  if (!g) return 0;
  const cells = g.terrains.reduce((n, t) => n + (terrainCounts[t] || 0), 0) - (terrainCounts.spoiled?.[resource] || 0);
  return Math.max(0, cells) * (RESERVE_PER_CELL[resource] || 0) * (boosted ? RESERVE_BOOST : 1);
}

/**
 * Запас после смены максимума (добывающая постройка появилась или пропала, GDD §3.9.4):
 * вырос — остаток растёт на разницу (истощённый ждёт рейда); упал — остаток обрезается.
 */
function resyncReserve(amount, oldMax, newMax) {
  if (newMax > oldMax) return amount > 0 ? amount + (newMax - oldMax) : 0;
  return Math.min(amount, newMax);
}

/** Уровень запаса словами: plenty | medium | low | depleted. */
function reserveLevel(amount, max) {
  if (amount <= 0) return 'depleted';
  const share = amount / max;
  if (share > 0.6) return 'plenty';
  if (share > 0.25) return 'medium';
  return 'low';
}

/** Дефицит: множитель времени и прибавка к шансу провала по уровню запаса (нет запаса — без штрафа). */
function scarcity(reserve) {
  if (!reserve || !reserve.max) return { level: 'plenty', ...SCARCITY.plenty };
  const level = reserveLevel(reserve.amount, reserve.max);
  return { level, ...(SCARCITY[level] || SCARCITY.plenty) };
}

/** Число запаса для игрока — примерное: до 10 точно, дальше с шагом 5 («≈40 из 120», GDD §3.6.1). */
function approxReserve(amount) {
  const n = Math.max(0, Math.floor(Number(amount)));
  return n <= 10 ? n : Math.round(n / 5) * 5;
}

/** Запас на исходе: ещё не кончился, но меньше RESERVE_WARN_SHARE — скоро проснётся рейд-босс. */
function reserveRunsOut(amount, max) {
  return Number(amount) > 0 && Number(amount) < Number(max) * RESERVE_WARN_SHARE;
}

/** Рейд-босс ресурса и его здоровье (в стартовой зоне — слабый). */
function raidBossFor(resource, isStarterZone, bossKey = null) {
  const key = bossKey || RAID_BOSS_OF[resource];
  const hp = Math.round(RAID.bossHp[key] * (isStarterZone ? RAID.starterScale : 1));
  return { key, hp, scale: isStarterZone ? RAID.starterScale : 1 };
}

/** Молодой босс стартовой зоны — тот же вид: награда, вещь и шутки общие. */
const adultBoss = (bossKey) => String(bossKey).replace(/_young$/, '');

/**
 * Босс выбитой дичи (GDD §3.6.1): группа зверей, которую били чаще; поровну — кого победили последним.
 * @param {{ monster, kills, last_at }[]} kills — победы на территории с прошлого босса
 */
function gameBossOf(kills) {
  const score = Object.entries(GAME.bosses).map(([key, b]) => {
    const rows = kills.filter((k) => b.prey.includes(k.monster));
    return { key, n: rows.reduce((s, k) => s + Number(k.kills), 0), last: Math.max(0, ...rows.map((k) => new Date(k.last_at).getTime())) };
  });
  return score.sort((a, b) => b.n - a.n || b.last - a.last)[0].key; // никого не били — первый в списке
}

/** Что дают участникам: сам ресурс, а за дичь — своё у каждого босса (дичь — не предмет). */
function raidRewardItem(resource, bossKey) {
  return resource === GAME.resource ? GAME.bosses[adultBoss(bossKey)]?.reward || GAME.rewardItem : resource;
}

/** Ключ имени босса, который проснётся: у дичи он зависит от того, кого били, — словами. */
function nextBossName(resource) {
  return resource === GAME.resource ? 'game_boss' : raidBossFor(resource, false).key;
}

/**
 * Вещь с босса (GDD §3.6.1): выпала ли и кому — случайно, по доле урона.
 * @returns {{ typeKey, slimeId }|null}
 */
function rollTrophy(rng, bossKey, damage) {
  const typeKey = RAID.trophies[adultBoss(bossKey)];
  const total = damage.reduce((s, d) => s + Number(d.damage), 0);
  if (!typeKey || !total) return null;
  if (rng.next() >= (adultBoss(bossKey) === bossKey ? RAID.trophyChance : RAID.trophyChanceStarter)) return null;
  let left = rng.next() * total;
  const hit = damage.filter((d) => Number(d.damage) > 0);
  const winner = hit.find((d) => (left -= Number(d.damage)) < 0) || hit.at(-1);
  return { typeKey, slimeId: winner.slime_id };
}

/**
 * Награда участникам по доле урона. pool — сколько ресурса раздать.
 * @param {{slime_id, damage}[]} damage
 * @returns {{slimeId, quantity}[]}
 */
function raidRewards(damage, pool) {
  const total = damage.reduce((s, d) => s + Number(d.damage), 0);
  if (!total) return [];
  return damage
    .filter((d) => Number(d.damage) > 0)
    .map((d) => ({ slimeId: d.slime_id, quantity: Math.max(1, Math.round((pool * Number(d.damage)) / total)) }));
}

/** «чч:мм» по МСК (время сезонов и погоды). */
function localHm(date) {
  const d = new Date(new Date(date).getTime() + YEAR.tzOffsetMin * 60000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

module.exports = {
  localHm, seasonAt, nextSeasonStart, weatherAt, weatherDay, forecast, effectsAt, seasonalTerrain, seasonalYield,
  reserveMax, resyncReserve, RESERVE_BOOST, reserveLevel, approxReserve, reserveRunsOut, scarcity, raidBossFor, raidRewards, gameBossOf, raidRewardItem, nextBossName, rollTrophy, DAY, HOUR
};
