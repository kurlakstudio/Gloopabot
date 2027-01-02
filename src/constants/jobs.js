'use strict';

// Работа и наём (GDD §3.14). Стартовые значения баланса.

// Должность каждой постройки (§3.14.3): один вид работника и одно место. skill — навык
// требования (null — без навыка: мэр ратуши делает дело по худшему показателю);
// minPractice — порог по умолчанию (владелец может только поднять); perk — нужный перк.
// craft — ремесленник по заказу хозяина (рецепты навыка skill); yard — работник фермерской (§3.9.11).
const JOB_POSTS = Object.freeze({
  // Смотритель усадьбы (2026-12-14, раньше ключник): сторожит и находит медные монеты (STEWARD).
  manor:       { post: 'warden', skill: 'management', minPractice: 0 },
  tavern:      { post: 'keeper', skill: 'guarding', minPractice: 0 },
  storage:     { post: 'storekeeper', skill: 'guarding', minPractice: 0 },
  tannery:     { post: 'tanner', skill: 'tanning', minPractice: 25, craft: true },
  farm:        { post: 'farmhand', skill: 'farming', minPractice: 0, yard: true },
  pasture:     { post: 'herder', skill: 'husbandry', minPractice: 0, yard: true },
  coop:        { post: 'poultry_keeper', skill: 'husbandry', minPractice: 0, yard: true },
  market:      { post: 'clerk', skill: 'trading', minPractice: 0 },
  quest_board: { post: 'scribe', skill: 'questing', minPractice: 0 },
  library:     { post: 'librarian', skill: 'scholarship', minPractice: 25, perk: 'literacy' },
  town_hall:   { post: 'mayor', skill: null, minPractice: 0 },
  // Перерабатывающие (GDD §3.9.9): раз в час — попытка переработать сырьё со склада постройки.
  smelter:     { post: 'founder', skill: 'smithing', minPractice: 0, process: true },
  potter_workshop: { post: 'potter', skill: 'pottery', minPractice: 0, process: true },
  smithy:      { post: 'smith', skill: 'smithing', minPractice: 0, process: true },
  weaving:     { post: 'weaver', skill: 'weaving', minPractice: 0, process: true },
  sugar_house: { post: 'sugar_boiler', skill: 'cooking', minPractice: 0, process: true },
  eatery:      { post: 'innkeeper', skill: 'cooking', minPractice: 0, process: true },
  mint:        { post: 'minter', skill: 'minting', minPractice: 0, process: true },
  // Добывающие постройки (GDD §3.9.4): раз в час — шанс добыть единицу на склад постройки.
  forestry:       { post: 'woodcutter', skill: 'woodcutting', minPractice: 0, extract: true },
  quarry:         { post: 'stonecutter', skill: 'mining', minPractice: 0, extract: true },
  copper_mine:    { post: 'miner', skill: 'mining', minPractice: 0, extract: true },
  clay_pit:       { post: 'clay_digger', skill: 'foraging', minPractice: 0, extract: true },
  reed_bed:       { post: 'reed_cutter', skill: 'foraging', minPractice: 0, extract: true },
  fishing_hut:    { post: 'fisher', skill: 'fishing', minPractice: 0, extract: true },
  mushroom_glade: { post: 'mushroomer', skill: 'foraging', minPractice: 0, extract: true },
  berry_patch:    { post: 'berry_picker', skill: 'foraging', minPractice: 0, extract: true },
  herb_garden:    { post: 'herbalist', skill: 'foraging', minPractice: 0, extract: true },
  flax_plot:      { post: 'flax_grower', skill: 'foraging', minPractice: 0, extract: true },
  stubble:        { post: 'reaper', skill: 'foraging', minPractice: 0, extract: true },
  hunting_lodge:  { post: 'gamekeeper', skill: 'hunting', minPractice: 0, extract: true }
});

// Работник добывающей постройки (GDD §3.9.4): за круг — одна попытка; шанс как у ручной добычи
// (GATHER_RULES), качество — на грейд выше природного.
const EXTRACTION = Object.freeze({ perRound: 1, quality: Object.freeze([[2, 0.90], [3, 0.09], [4, 0.01]]) });

// Смотритель усадьбы (GDD §3.14.3): за круг — шанс медной монеты, растёт от «Управления».
const STEWARD = Object.freeze({ coin: 'coin_copper', base: 0.10, perPractice: 0.025 / 100, max: 0.35 });

const JOBS = Object.freeze({
  practiceSteps: [0, 25, 50, 100, 250],   // пороги практики, которые выбирает владелец
  salaryCoins: ['coin_copper'],            // металл оклада (пока только медь, §4.1)
  salaryAmounts: [0, 1, 2, 3, 5, 10],      // монет за смену (GDD §3.14.4); 0 — даром (по умолчанию своим)
  applicationHours: 24,                    // заявка живёт сутки, потом отзывается сама
  shiftMinutes: 240,                       // смена …
  roundMinutes: 60,                        // … кругами обязанностей по часу (итог — одним сообщением)
  checkMinutes: 30,                        // проверка суток, прогулов и закрытых мест (воркер)
  quotaMinutes: 720,                       // норма: 12 ч смен …
  dayHours: 24,                            // … за рабочие сутки
  absenceLimit: 2,                         // прогулов подряд до увольнения
  orderCounts: [5, 10, 20, 50]             // заказ ремесленнику: сколько сделать (по кругу; 0 — снять)
});

module.exports = { JOB_POSTS, JOBS, EXTRACTION, STEWARD };
