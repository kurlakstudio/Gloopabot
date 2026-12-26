'use strict';

// Поле и стадо фермерских построек (GDD §3.9.11). Чистые правила. Глобального тика нет: состояние
// хранится на момент at, а сколько выросло с тех пор — досчитывается по погоде и сезону целыми часами.
// Состояние (buildings.state.yard) — { at, crop } у поля, { at, heads, breed, goods, trough } у стада;
// вид животных и сколько голов оставлять — выбор хозяина, рядом: state.animal, state.keep.

const { FIELD, ANIMALS, HERD, HUSBANDRY, GRAINS } = require('../constants/husbandry');
const { BUILDINGS } = require('../constants/buildings');
const worldSim = require('./world');

const HOUR = 60 * 60 * 1000;
const MAX_HOURS = 24 * 90; // дольше досчитывать незачем: за это время всё устоялось

/** Описание двора постройки: { field: true } | { animals: [...] } | null. */
const yardDef = (kind) => BUILDINGS[kind]?.yard || null;

/** Кого разводят: выбор хозяина, иначе первый из списка; у поля — null. */
function animalOf(b) {
  const list = yardDef(b.kind)?.animals;
  if (!list) return null;
  return list.includes(b.state?.animal) ? b.state.animal : list[0];
}

/** Сколько голов оставлять; лишних забивает работник. По умолчанию — предел без одной. */
function keepOf(b) {
  const a = ANIMALS[animalOf(b)];
  const keep = Number(b.state?.keep) || a.max - 1;
  return Math.max(HERD.minHeads, Math.min(a.max - 1, keep));
}

/** Чем начинает постройка: пустое поле или первые животные. */
function fresh(b, now) {
  const at = new Date(now).toISOString();
  const animal = animalOf(b);
  return animal ? { at, heads: ANIMALS[animal].start, breed: 0, goods: 0, trough: 0 } : { at, crop: null };
}

/** Погода и сезон часа; сутки погоды считаются один раз на проход. */
function hourReader() {
  let seg = null;
  return (t) => {
    if (!seg || t < seg.from || t >= seg.to) {
      const w = worldSim.weatherAt(new Date(t));
      seg = { key: w.key, from: w.from.getTime(), to: w.to.getTime(), hours: (w.to.getTime() - w.from.getTime()) / HOUR };
    }
    return { weather: seg.key, segmentHours: seg.hours, season: worldSim.seasonAt(new Date(t)).key };
  };
}

const cropLeft = (crop) => (crop ? Math.max(0, Math.floor(FIELD.yield * crop.health + 1e-6) - crop.taken) : 0);
const isRipe = (crop) => Boolean(crop) && crop.growth >= FIELD.growHours;
/** Спелого урожая сейчас (без надбавки за практику). */
const ripeNow = (yard) => (isRipe(yard?.crop) ? cropLeft(yard.crop) : 0);

/** Нужен ли стаду корм: зимой — всем, курам — круглый год. */
const needsFeed = (animal, season) => !ANIMALS[animal].grazes || season === 'winter';
const troughMax = (animal) => Math.ceil(ANIMALS[animal].max * ANIMALS[animal].feed * HERD.troughDays);
/** Больше суточного на дворе не копится: молоко киснет, яйца бьются. */
const goodsMax = (animal, heads) => (ANIMALS[animal].goods ? heads * ANIMALS[animal].goods.perDay : 0);

function fieldHour(crop, t, h) {
  if (!isRipe(crop)) {
    const watered = h.weather === 'heat' && crop.wateredUntil && t < new Date(crop.wateredUntil).getTime();
    crop.growth += FIELD.season[h.season] * (watered ? 1 : FIELD.weather[h.weather]);
    crop.health -= (FIELD.loss[h.weather] || 0) / h.segmentHours;
  } else {
    crop.ripe += 1;
    if (crop.ripe > FIELD.ripeHours) crop.health -= FIELD.rotPerDay / 24;
  }
  return cropLeft(crop) > 0 ? crop : null; // от урожая ничего не осталось — поле пустое
}

function herdHour(y, animal, h) {
  const a = ANIMALS[animal];
  if (needsFeed(animal, h.season)) {
    const need = (y.heads * a.feed) / 24;
    if (y.trough + 1e-9 < need) { y.trough = 0; return; } // голодное стадо не даёт продукции и не растёт
    y.trough -= need;
  }
  if (a.goods) {
    const k = (HERD.badWeather[h.weather] ?? 1) * (h.season === 'winter' ? a.winter : 1);
    y.goods = Math.min(goodsMax(animal, y.heads), y.goods + (y.heads * a.goods.perDay * k) / 24);
  }
  if (y.heads >= a.max) { y.breed = 0; return; }
  y.breed += 1 / a.breedHours;
  if (y.breed >= 1 - 1e-9) { y.heads += 1; y.breed = 0; }
}

/** Досчитать двор до now целыми часами; остаток часа ждёт следующего раза. Исходное не меняется. */
function advance(yard, animal, now) {
  const y = { ...yard, ...(yard.crop ? { crop: { ...yard.crop } } : {}) };
  const from = new Date(yard.at).getTime();
  const total = Math.floor((new Date(now).getTime() - from) / HOUR);
  if (total <= 0) return y;
  const read = hourReader();
  const start = Math.max(0, total - MAX_HOURS);
  for (let i = start; i < total; i++) {
    const t = from + i * HOUR;
    if (animal) herdHour(y, animal, read(t));
    else if (y.crop) y.crop = fieldHour(y.crop, t, read(t));
    else break;
  }
  y.at = new Date(from + total * HOUR).toISOString();
  return y;
}

/** Двор постройки на сейчас; не действует (запустение, стройка) — null: стадо разбежалось, поле заросло. */
function yardOf(b, now) {
  if (!yardDef(b.kind) || b.status !== 'active') return null;
  return advance(b.state?.yard || fresh(b, b.completed_at || now), animalOf(b), now);
}

/** Через сколько часов поле созреет при известной погоде; null — до зимы не успеет (или погибнет). */
function hoursToRipe(yard, now) {
  if (!yard?.crop || isRipe(yard.crop)) return null;
  const read = hourReader();
  let crop = { ...yard.crop };
  const from = new Date(yard.at).getTime();
  for (let i = 0; i < 24 * 14; i++) {
    crop = fieldHour(crop, from + i * HOUR, read(from + i * HOUR));
    if (!crop) return null;
    if (isRipe(crop)) return Math.max(1, Math.ceil((from + (i + 1) * HOUR - new Date(now).getTime()) / HOUR));
  }
  return null;
}

const sow = (now) => ({ growth: 0, health: 1, ripe: 0, taken: 0, sownAt: new Date(now).toISOString() });
const water = (crop, now) => ({ ...crop, wateredUntil: new Date(new Date(now).getTime() + FIELD.waterHours * HOUR).toISOString() });
const isWatered = (crop, now) => Boolean(crop?.wateredUntil) && new Date(crop.wateredUntil) > new Date(now);

/** Снять n единиц спелого; сняли всё — поле пустое. */
function reap(yard, n) {
  const crop = { ...yard.crop, taken: yard.crop.taken + n };
  return { ...yard, crop: cropLeft(crop) > 0 ? crop : null };
}

/** Собранное с надбавкой за практику; дробная часть — шансом. */
function withBonus(n, practice, random) {
  return worldSim.seasonalYield(n, 1 + Math.min(HUSBANDRY.bonusMax, (Number(practice) || 0) * HUSBANDRY.bonusPerPractice), random);
}

/**
 * Можно ли действие op сейчас. @returns {string|null} код отказа: field_busy | field_empty | field_winter |
 * already_watered | not_ripe | trough_full | no_goods | last_pair | not_here
 */
function refusal(b, yard, op, now) {
  if (!yard) return 'not_here';
  const animal = animalOf(b);
  if (!animal) {
    if (op === 'sow') return yard.crop ? 'field_busy' : worldSim.seasonAt(now).key === 'winter' ? 'field_winter' : null;
    if (op === 'water') return !yard.crop || isRipe(yard.crop) ? 'field_empty' : isWatered(yard.crop, now) ? 'already_watered' : null;
    if (op === 'harvest') return !yard.crop ? 'field_empty' : ripeNow(yard) > 0 ? null : 'not_ripe';
    return 'not_here';
  }
  if (op === 'feed') return troughMax(animal) - yard.trough < 1 ? 'trough_full' : null;
  if (op === 'collect') return Math.floor(yard.goods + 1e-6) > 0 ? null : 'no_goods';
  if (op === 'slaughter') return yard.heads > HERD.minHeads ? null : 'last_pair';
  return 'not_here';
}

/** Кто выходит в округу вместо дичи: у пастбища — смотря кого разводят. */
function wildOf(b) {
  const animal = yardDef(b.kind)?.animals ? animalOf(b) : null;
  return animal ? ANIMALS[animal].monster : BUILDINGS[b.kind]?.pollution?.monster || null;
}

/**
 * Что показать на карточке: строки { key, params, keys } — ключи локали, одинаковые для бота и сайта.
 */
function describe(b, now) {
  const animal = animalOf(b);
  const yard = yardOf(b, now);
  if (!yard) return [{ key: animal ? 'yard.fled' : 'yard.overgrown' }];
  const season = worldSim.seasonAt(now).key;
  const weather = worldSim.weatherAt(now).key;
  const lines = [];
  if (!animal) {
    const { crop } = yard;
    const item = `item.${FIELD.crop}`;
    if (!crop) return [{ key: season === 'winter' ? 'yard.field_winter' : 'yard.field_empty', params: { seeds: FIELD.seeds } }];
    if (isRipe(crop)) {
      const left = FIELD.ripeHours - crop.ripe;
      return [{ key: left > 0 ? 'yard.field_ripe' : 'yard.field_rots', params: { n: cropLeft(crop), hours: Math.max(1, left), pct: Math.round(FIELD.rotPerDay * 100) }, keys: { item } }];
    }
    const hours = hoursToRipe(yard, now);
    lines.push({ key: 'yard.field_growing', params: { pct: Math.floor((crop.growth / FIELD.growHours) * 100), n: cropLeft(crop) }, keys: { item } });
    lines.push(hours ? { key: 'yard.field_eta', params: { hours } } : { key: 'yard.field_late' });
    if (isWatered(crop, now)) lines.push({ key: 'yard.watered' });
    else if (weather === 'heat') lines.push({ key: 'yard.heat' });
    return lines;
  }
  const a = ANIMALS[animal];
  lines.push({ key: 'yard.herd', params: { n: yard.heads, max: a.max, keep: keepOf(b) }, keys: { animal: `yard.animal_${animal}` } });
  if (a.goods) lines.push({ key: 'yard.goods', params: { n: Math.floor(yard.goods + 1e-6), max: goodsMax(animal, yard.heads) }, keys: { item: `item.${a.goods.item}` } });
  const need = needsFeed(animal, season);
  if (need) lines.push({ key: yard.trough > 0 ? 'yard.trough' : 'yard.hungry', params: { n: Math.ceil(yard.trough), max: troughMax(animal), perDay: Math.ceil(yard.heads * a.feed) } });
  else lines.push({ key: 'yard.grazes' });
  if (yard.heads < a.max && (!need || yard.trough > 0)) lines.push({ key: 'yard.breed', params: { hours: Math.max(1, Math.ceil((1 - yard.breed) * a.breedHours)) } });
  return lines;
}

module.exports = {
  GRAINS, yardDef, animalOf, keepOf, fresh, advance, yardOf, hoursToRipe, isRipe, ripeNow, isWatered, sow, water, reap, withBonus,
  needsFeed, troughMax, goodsMax, refusal, wildOf, describe
};
