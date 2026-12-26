'use strict';

// Фермерские постройки (GDD §3.9.11): поле, пастбище, курятник. Стартовые значения баланса.
// Время — реальные часы; погода и сезон — общие для мира (constants/world.js).

/** Зерно: им сеют и кормят. Первым берётся дикое — пшеница нужнее на кухне. */
const GRAINS = Object.freeze(['wild_grain', 'wheat']);

const FIELD = Object.freeze({
  crop: 'wheat',
  seeds: 8,                 // зёрен на посев
  yield: 40,                // урожай без потерь и надбавок
  growHours: 48,            // часов роста при обычной погоде
  season: Object.freeze({ spring: 1, summer: 1.25, autumn: 1, winter: 0 }),
  weather: Object.freeze({ clear: 1, fog: 1, rain: 1.5, heat: 0.5, storm: 0.5, frost: 0 }),
  waterHours: 24,           // полив держится сутки: в жару поле растёт как в ясную погоду
  loss: Object.freeze({ storm: 0.05, frost: 0.1 }), // доля урожая за один отрезок такой погоды, пока растёт
  ripeHours: 24,            // спелое стоит без потерь …
  rotPerDay: 0.2            // … потом теряет по 20 % урожая в сутки
});

/**
 * Животные: max — предел стада; start — сколько появляется с постройкой; breedHours — часов на
 * прибавку одной головы; feed — зерна на голову в сутки; grazes — весной, летом и осенью пасётся сам;
 * goods — продукция с головы в сутки; slaughter — что даёт забой; winter — множитель продукции зимой;
 * monster — кто дичает в округе.
 */
const ANIMALS = Object.freeze({
  sheep:   { max: 6,  start: 2, breedHours: 72, feed: 1,    grazes: true,  goods: { item: 'wool', perDay: 1 },  slaughter: { tender_meat: 4 }, winter: 1, monster: 'feral_sheep' },
  cow:     { max: 4,  start: 2, breedHours: 96, feed: 2,    grazes: true,  goods: { item: 'milk', perDay: 2 },  slaughter: { tender_meat: 8 }, winter: 1, monster: 'feral_cow' },
  pig:     { max: 8,  start: 2, breedHours: 36, feed: 1,    grazes: true,  goods: null,                         slaughter: { tender_meat: 6, leather: 2 }, winter: 1, monster: 'feral_pig' },
  chicken: { max: 12, start: 4, breedHours: 24, feed: 0.25, grazes: false, goods: { item: 'egg', perDay: 1 },   slaughter: { poultry: 2 }, winter: 0.5, monster: 'feral_rooster' }
});

const HERD = Object.freeze({
  minHeads: 2,              // последнюю пару не забить и не увести
  troughDays: 3,            // кормушка вмещает корм полного стада на 3 дня
  badWeather: Object.freeze({ storm: 0.5, frost: 0.5 }) // множитель продукции
});

const HUSBANDRY = Object.freeze({
  minutes: 10,              // одно действие руками, игровых минут
  bonusPerPractice: 1 / 2000, // надбавка к собранному: +5 % за 100 практики …
  bonusMax: 0.25,           // … не больше +25 %
  robShare: 0.3,            // за разбой уносят 30 % склада, спелого урожая и готовой продукции
  robCooldownHours: 6       // ограбленное не грабят 6 часов
});

/** Действия на поле и в стаде. */
const OPS = Object.freeze({ field: Object.freeze(['sow', 'water', 'harvest']), herd: Object.freeze(['feed', 'collect', 'slaughter']) });

module.exports = { GRAINS, FIELD, ANIMALS, HERD, HUSBANDRY, OPS };
