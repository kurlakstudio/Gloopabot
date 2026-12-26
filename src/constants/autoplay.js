'use strict';

// Самоиграйка и характер (GDD §3.5.7, утверждено 2026-12-09). Время — реальное.

const AUTOPLAY = Object.freeze({
  idleMinutes: 60,      // столько слайм без дела (и без АФК) — и начинается самоиграйка
  sleepIdleMinutes: 15, // то же после сна: выспался и стоит — ждать час незачем
  holdIdleMinutes: 15,  // «Стоять здесь» после ручного действия: забота о себе — через 15 мин (GDD §3.5.9)
  checkMinutes: 15,     // как часто воркер ищет таких слаймов
  wanderMinutes: 30,    // нечего делать (у Обжоры — сыт) — раз в 30 мин шаг в случайную сторону
  radius: 5,            // не дальше 5 клеток от места, где самоиграйка началась
  retryMinutes: 15      // не вышло начать дело — подумать снова через 15 игровых минут
});

// Характеры и их провалы (вторая волна — 2026-12-09). Первый и у старых слаймов — «Обжора»;
// новому слайму — случайный из всех.
const TEMPERAMENTS = Object.freeze({
  glutton: { icon: '🍽' },
  sleepy: { icon: '😴', napMinutes: 60, snoreChance: 0.1 },                 // Соня: храп будит зверя
  hamster: { icon: '🐹', maxLoad: 2, dropChance: 0.15 },                    // Хомяк: тащит до ×2 грузоподъёмности, роняет
  fisher: { icon: '🎣', junkChance: 0.3, riverChance: 0.05, riverFatigue: 15, seekRadius: 5 },
  brawler: { icon: '⚔️', stumpChance: 0.25 },                               // Задира: дерётся с пнём
  tourist: { icon: '🧭', radius: 10, lostChance: 0.25, lostFatigue: 5, souvenirChance: 0.2 },
  inventor: { icon: '🧪', boomChance: 0.7, boomFatigue: 10 },               // Изобретатель: «бабах»
  minstrel: { icon: '🎵', seekRadius: 5, singerHours: 3, targetHours: 24 }, // Менестрель: серенады
  coward: { icon: '🐰', courageMinutes: 60 },                               // Трусливый охотник: плевок — и бежать
  // Грибной плутала (2026-12-26): ищет грибы, раз в snackMinutes ест сырой; видения; заплутал — на strayMin…strayMax клеток.
  rambler: { icon: '🍄', resource: 'mushrooms', radius: 10, seekRadius: 10, snackMinutes: 30, visionChance: 0.5, strayChance: 0.5, strayMin: 3, strayMax: 6 }
});
const TEMPERAMENT_KEYS = Object.freeze(Object.keys(TEMPERAMENTS));

// Хлам (GDD §3.5.7): улов Рыбака, сувениры Туриста. Водоросли и банку Обжора съест — и отравится.
const JUNK = Object.freeze({ fisher: ['boot', 'seaweed', 'rusty_can'], tourist: ['souvenir_pebble', 'souvenir_postcard'] });

module.exports = { AUTOPLAY, TEMPERAMENTS, TEMPERAMENT_KEYS, JUNK };
