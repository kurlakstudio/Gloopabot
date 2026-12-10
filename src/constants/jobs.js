'use strict';

// Работа и наём (GDD §3.14). Стартовые значения баланса.

// Должность каждой постройки (§3.14.3): один вид работника и одно место. skill — навык
// требования (null — без навыка: смотритель ратуши делает дело по худшему показателю);
// minPractice — порог по умолчанию (владелец может только поднять); perk — нужный перк.
// craft — ремесленник по заказу хозяина (рецепты навыка skill); farm — батрак.
const JOB_POSTS = Object.freeze({
  manor:       { post: 'keeper', skill: 'guarding', minPractice: 0 },
  tavern:      { post: 'keeper', skill: 'guarding', minPractice: 0 },
  storage:     { post: 'storekeeper', skill: 'guarding', minPractice: 0 },
  smithy:      { post: 'smith', skill: 'smithing', minPractice: 25, craft: true },
  tannery:     { post: 'tanner', skill: 'tanning', minPractice: 25, craft: true },
  weaving:     { post: 'weaver', skill: 'weaving', minPractice: 0, craft: true },
  farm:        { post: 'farmhand', skill: 'farming', minPractice: 0, farm: true },
  market:      { post: 'clerk', skill: 'trading', minPractice: 0 },
  quest_board: { post: 'scribe', skill: 'questing', minPractice: 0 },
  library:     { post: 'librarian', skill: 'scholarship', minPractice: 25, perk: 'literacy' },
  town_hall:   { post: 'warden', skill: null, minPractice: 0 }
});

const JOBS = Object.freeze({
  practiceSteps: [0, 25, 50, 100, 250],   // пороги практики, которые выбирает владелец
  salaryCoins: ['coin_copper'],            // металл оклада (пока только медь, §4.1)
  salaryAmounts: [0, 1, 2, 3, 5, 10],      // монет за час смены; 0 — даром (по умолчанию своим)
  applicationHours: 24,                    // заявка живёт сутки, потом отзывается сама
  shiftMinutes: 240,                       // смена …
  roundMinutes: 60,                        // … кругами обязанностей по часу (итог — одним сообщением)
  checkMinutes: 30,                        // проверка суток, прогулов и закрытых мест (воркер)
  quotaMinutes: 720,                       // норма: 12 ч смен …
  dayHours: 24,                            // … за рабочие сутки
  absenceLimit: 2,                         // прогулов подряд до увольнения
  orderCounts: [5, 10, 20, 50]             // заказ ремесленнику: сколько сделать (по кругу; 0 — снять)
});

module.exports = { JOB_POSTS, JOBS };
