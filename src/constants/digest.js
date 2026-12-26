'use strict';

// Сводки и уведомления (GDD §8.1; техдизайн слоя 4). Стартовые значения.

// Часы сводок по местному времени для каждой частоты (раз в день). 0 — только по запросу.
const DIGEST_HOURS = Object.freeze({
  4: [9, 13, 17, 21],
  2: [9, 21],
  1: [9],
  0: []
});

const DIGEST = Object.freeze({
  defaultPerDay: 2,
  jitterMinutes: 20,        // разброс времени сводки — не упираться в лимиты Telegram
  highlights: 3,            // строк журнала с юмором в блоке слайма
  recentTemplates: 3,       // недавние варианты шаблона не повторяются
  journalRetentionDays: 30  // сырые записи журнала хранятся 30 дней (GDD §13.7)
});

// Часовой пояс по умолчанию — по языку (Telegram его не сообщает), в минутах от UTC.
const DEFAULT_TZ_BY_LANG = Object.freeze({ ru: 180, en: 0 });

// Категории мгновенных уведомлений (GDD §8.1.2). Каждую можно выключить.
const ALERT_CATEGORIES = Object.freeze(['death', 'afk', 'mastery', 'results']);

const DEFAULT_SETTINGS = Object.freeze({
  digestPerDay: DIGEST.defaultPerDay,
  categories: { death: true, afk: true, mastery: true, results: true },
  dnd: { enabled: false, start: 23, end: 8 }
});

// Важность событий журнала для выбора «интересных» строк сводки: больше — важнее.
const HIGHLIGHT_WEIGHT = Object.freeze({
  death: 100,
  'skill.mastered': 80,
  'raid.win': 78,
  'raid.trophy': 79,
  'ruins.win': 78,
  'pvp.kill': 74,
  'food.poisoned': 70,   // отравление — смешно, в сводку повыше (GDD §3.5.2)
  'hunt.boss_met': 66,
  'build.complete': 58,
  'fight.win': 60,
  'fight.fled': 50,
  'world.depleted': 45,
  'banditry.done': 45,
  'war.siege': 42,
  revive: 40,
  'quest.done': 35,
  'build.site': 32,
  'craft.done': 30,
  'market.sold': 26,
  'trade.done': 26,
  'science.research': 25,
  'farm.done': 25,
  'settlement.work': 25,
  'repair.done': 22,
  'gather.success': 20,
  'gather.fail': 15,
  'build.step': 12,
  'build.delivered': 12,
  'sleep.done': 10,
  'hunt.miss': 8,
  'move.arrived': 5,
  'autoplay.on': 9,
  'autoplay.snore': 72,
  'autoplay.stump': 71,
  'autoplay.fled': 70,
  'autoplay.strayed': 70,
  'autoplay.visions': 69,
  'autoplay.boom': 69,
  'autoplay.river': 68,
  'autoplay.sang': 67,
  'autoplay.dropped': 64,
  'autoplay.junk': 63,
  'autoplay.lost': 50,
  'autoplay.souvenir': 48,
  'autoplay.invent': 47,
  'autoplay.sang_stump': 46,
  'autoplay.raw': 20,
  'autoplay.work': 45,
  'autoplay.wander': 6,
  'item.dropped': 5
});

// «📖 Последние дела» слайма (GDD §8.3): сколько записей на экране.
const DIARY = Object.freeze({ entries: 20 });

module.exports = { DIARY, DIGEST_HOURS, DIGEST, DEFAULT_TZ_BY_LANG, ALERT_CATEGORIES, DEFAULT_SETTINGS, HIGHLIGHT_WEIGHT };
