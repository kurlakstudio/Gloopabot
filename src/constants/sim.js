'use strict';

// Параметры симуляции.

// Ускорение времени для разработки и отладки: SIM_TIME_SCALE=60 — минута игры за секунду.
// В продакшене не задаётся (1 — реальное время, как в GDD).
const SIM_TIME_SCALE = Math.max(1, Number(process.env.SIM_TIME_SCALE) || 1);

// Планировщик (техдизайн слоя 1, §3).
const SCHEDULER = Object.freeze({
  pollIntervalMs: 1000,
  batchSize: 100,
  maxAttempts: 5,
  retryDelayMs: 30 * 1000
});

// Отправитель исходящих сообщений.
const SENDER = Object.freeze({
  pollIntervalMs: 1000,
  batchSize: 20,
  maxAttempts: 5
});

// Имя слайма.
// 28 — чтобы влезало самое длинное случайное имя («Мечтательный Головастик 1234»).
const SLIME_NAME = Object.freeze({ minLength: 2, maxLength: 28 });

module.exports = { SIM_TIME_SCALE, SCHEDULER, SENDER, SLIME_NAME };
