'use strict';

// Работа и наём (GDD §3.14). Стартовые значения баланса.

// Должность каждой постройки (§3.14.3): один вид работника и одно место. skill — навык
// требования (null — без навыка: смотритель ратуши делает дело по худшему показателю);
// minPractice — порог по умолчанию (владелец может только поднять); perk — нужный перк.
const JOB_POSTS = Object.freeze({
  manor:       { post: 'keeper', skill: 'guarding', minPractice: 0 },
  tavern:      { post: 'keeper', skill: 'guarding', minPractice: 0 },
  storage:     { post: 'storekeeper', skill: 'guarding', minPractice: 0 },
  smithy:      { post: 'smith', skill: 'smithing', minPractice: 25 },
  tannery:     { post: 'tanner', skill: 'tanning', minPractice: 25 },
  weaving:     { post: 'weaver', skill: 'weaving', minPractice: 0 },
  farm:        { post: 'farmhand', skill: 'farming', minPractice: 0 },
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
  shiftMinutes: 240,                       // смена (слой 2)
  quotaMinutes: 720,                       // норма: 12 ч смен …
  dayHours: 24,                            // … за рабочие сутки
  absenceLimit: 2                          // прогулов подряд до увольнения
});

module.exports = { JOB_POSTS, JOBS };
