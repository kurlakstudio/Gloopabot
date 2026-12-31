'use strict';

// АФК и поведение (GDD §3.5; техдизайн слоя 3). Стартовые значения баланса.

const AFK = Object.freeze({
  sleepAtFatigue: 90,      // в АФК слайм ложится спать заранее, не доводя до 100
  noteRepeatHours: 6,      // та же заметка АФК — не чаще раза в 6 часов (против спама)
  idleRecheckMinutes: 15,  // делать нечего — подумать снова через 15 игровых минут
  idlePlayMinutes: 15,     // столько без дела в АФК — и самоиграйка, пока сценариям нечего делать (GDD §3.5.7)
  idlePlayBag: 0.5,        // в ней собирает и охотится, пока сумка занята меньше чем наполовину: место — сценариям
  restMinutes: 15,         // мало здоровья и нечего есть — отдыхать порциями по 15 минут
  roundMinutes: 1,         // бой в АФК: один раунд — одна игровая минута
  maxThinkLoops: 20,       // защита от зацикливания внутри одного решения
  shelterMaxCells: 6,      // в АФК идти спать в убежище, если оно не дальше 6 клеток (слой 7c)
  hpResumePct: 80          // после остановки по «мало здоровья» — отдыхать до 80 % здоровья
});

// Дорога домой (GDD §3.5.8): где спать, порог сна с учётом пути, последние силы на усталости 100.
const BED = Object.freeze({
  places: ['near', 'home', 'here'], // «Где спать»: дома, если близко (AFK.shelterMaxCells) | всегда дома | где стоит
  minSleepAt: 60,         // порог сна с дорогой не ниже: иначе дом слишком далеко — спит на месте
  lastStrengthCells: 6,   // без сил: до постели — не дальше 6 клеток, просто идти — 6 клеток на всё время до сна
  lastStrengthStep: 2     // и шаг вдвое дольше
});

// Почему дело не началось — словами (afk.why_<код>); прочие коды — afk.why_other.
const FAIL_REASONS = Object.freeze([
  'busy', 'exhausted', 'not_here', 'inventory_full', 'no_inputs', 'depleted', 'claimed', 'out_of_season', 'land_closed', 'toll_unpaid',
  'builder_skill', 'nothing_to_build', 'not_site', 'need_station', 'need_knowledge', 'no_path', 'no_job', 'shift_not_here',
  'shift_no_inspiration', 'defenders', 'no_war', 'no_manor', 'no_target', 'no_room', 'no_storage', 'no_market', 'no_coins',
  'no_board', 'limit', 'no_monsters', 'refused'
]);

// Лимиты сложности поведения (GDD §3.5.5, техдизайн слоя 3, §9).
const LIMITS = Object.freeze({
  scenarios: { base: 2, max: 6 },  // +1 за каждый освоенный навык добычи или ремесла
  steps: { base: 4, max: 8 }       // +1 за каждую пройденную веху любого навыка
});

// Реакции по умолчанию (GDD §3.5.4). hpLow.threshold — проценты; 0 — реакция выключена.
const DEFAULT_REACTIONS = Object.freeze({
  hpLow: { threshold: 30 },
  inventoryFull: { action: 'stop' },
  toolBroken: { action: 'skip' },
  attacked: { action: 'fight' },  // на слайма напали (слой 8c): fight | flee
  sleepPlace: { action: 'near' }, // где спать (GDD §3.5.8): near | home | here
  badFood: { action: 'eat' }      // несвежая еда (GDD §3.5.2): eat — есть всё | no_poor — не есть ⚪ | no_bad — не есть ⚪ и 🟢
});

const HP_THRESHOLDS = Object.freeze([0, 30, 50, 70]);

// Реакция «несвежая еда»: по кругу; minQuality — худшее качество, которое слайм ещё ест.
const BAD_FOOD = Object.freeze({ order: ['eat', 'no_poor', 'no_bad'], minQuality: { eat: 1, no_poor: 2, no_bad: 3 } });
const STOP_HP_CHOICES = Object.freeze([0, 30, 50, 70]);

// Варианты «до какого момента» для шагов мастера (кнопки, без ввода текста).
const STEP_CHOICES = Object.freeze({
  gatherCount: [10, 20, 40],
  gatherTimes: [5, 10, 20],
  craftTimes: [1, 3, 5],
  huntWins: [1, 3, 5],
  huntHpAbove: [50],
  sellQty: [5, 10, 20],
  eatQuality: [1, 2, 3], // «Поесть со склада» (GDD §3.5.3): не хуже ⚪ / 🟢 / 🔵 (выше качества пока нет)
  eatSlots: [1, 2, 3]
});

// Условие запуска «на складе рода»: варианты порога (кнопки).
const STOCK_CHOICES = Object.freeze({ ge: [1, 5, 10, 20, 50, 100], lt: [10, 20, 50, 100, 200] });

const TACTICS = Object.freeze(['counter', 'melee', 'ranged', 'block']);

// Заготовки сценариев (GDD §3.5.6): стартовая точка, которую игрок правит.
const PRESETS = Object.freeze({
  // «Собирать»: ест слайм и так — по правилу «Еда» (GDD §3.5.2), отдельный шаг не нужен.
  forage_eat: {
    steps: [
      { type: 'gather', resource: 'berries', until: { kind: 'count', n: 20 } }
    ],
    repeat: true
  },
  hunt_cook: {
    steps: [
      { type: 'hunt', until: { kind: 'wins', n: 3 }, tactic: 'counter' },
      { type: 'craft', recipe: 'fried_meat', until: { kind: 'materials' } }
    ],
    repeat: true
  },
  craft_all: {
    steps: [
      { type: 'craft', recipe: 'flatbread', until: { kind: 'materials' } }
    ],
    repeat: false
  }
});

// Имя сценария от игрока (GDD §3.5.6): 1–24 символа, как имя метки.
const SCENARIO_NAME_MAX = 24;

// Общих сценариев у рода (GDD §3.5.10).
const SHARED_SCENARIOS_MAX = 10;
// Раздать общий сценарий — за раз, сколько бы слаймов ни выбрали; из казны рода (GDD §4.2).
const SHARE_COST = Object.freeze({ coin: 'coin_copper', amount: 1 });

module.exports = { SHARED_SCENARIOS_MAX, SHARE_COST, FAIL_REASONS, AFK, BED, SCENARIO_NAME_MAX, LIMITS, DEFAULT_REACTIONS, HP_THRESHOLDS, STOP_HP_CHOICES, STEP_CHOICES, STOCK_CHOICES, TACTICS, PRESETS, BAD_FOOD };
