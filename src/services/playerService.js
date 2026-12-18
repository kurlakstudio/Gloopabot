'use strict';

// Регистрация игрока: род и первый слайм в стартовой зоне (GDD §3.1, §9.2).

const players = require('../repositories/players');
const { firstToday } = require('../sim/analytics');
const { dailyActive } = require('./analytics');
const world = require('../repositories/world');
const { SLIME_NAME } = require('../constants/sim');
const { SLIME_NAME_PARTS, NAME_NUMBER } = require('../constants/slime-names');
const { normalizeLanguage } = require('../locales');

const NAME_ATTEMPTS = 20;

/**
 * Случайное имя «Прилагательное Существительное 1234» на языке игрока.
 * Язык — по тому же правилу, что и интерфейс бота (как в Farm-tg): «en-US», «de» → английское,
 * «ru», «uk», «kk»… и пустой код → русское.
 */
function randomSlimeName(language, random = Math.random) {
  const parts = SLIME_NAME_PARTS[normalizeLanguage(language)];
  const pick = (arr) => arr[Math.floor(random() * arr.length)];
  const number = NAME_NUMBER.min + Math.floor(random() * (NAME_NUMBER.max - NAME_NUMBER.min + 1));
  return `${pick(parts.adjectives)} ${pick(parts.nouns)} ${number}`;
}

/** Уникальное случайное имя (имена слаймов уникальны во всём мире, без учёта регистра). */
async function uniqueRandomName(db, language, random) {
  for (let i = 0; i < NAME_ATTEMPTS; i++) {
    const name = randomSlimeName(language, random);
    if (!(await players.isSlimeNameTaken(db, name))) return name;
  }
  throw new Error('[PLAYER] Не удалось подобрать уникальное имя слайма');
}

/**
 * Найти или создать игрока, род и первого слайма.
 * acquisition — { source, slug } из параметра /start (acquisition.js); пишется только новому игроку.
 * platform — 'bot' | 'web': откуда вход, для daily_active (GDD §12.2); без него — не считается.
 * @returns {{ user, house, slime, created: boolean }}
 */
async function ensurePlayer(database, { userId, username, firstName, language, acquisition = null, random = Math.random, platform = null }) {
  const result = await createOrLoadPlayer(database, { userId, username, firstName, language, random });
  // Первое действие за сутки МСК (новый игрок или /start, вход на сайт после перерыва) — daily_active (GDD §12.2).
  if (platform && firstToday(result.user.prev_active_at, new Date())) dailyActive(result.user, platform);
  // Источник игрока — только при создании рода (GDD §12.1), после коммита и не роняя регистрацию:
  // сбой записи (например, миграция 0052 ещё не применена) — только в лог.
  if (result.created && acquisition) {
    await players.setAcquisition(database, userId, acquisition)
      .catch((e) => console.error(`[ACQ] не записан источник ${userId}: ${e.message}`));
  }
  return result;
}

async function createOrLoadPlayer(database, { userId, username, firstName, language, random }) {
  return database.transaction(async (db) => {
    const user = await players.upsertUser(db, { userId, username, firstName, language });
    let house = await players.getHouseByUser(db, userId);
    if (house) {
      const slimes = await players.listSlimesOfHouse(db, house.id);
      const slime = slimes.find((s) => s.id === user.selected_slime_id) || slimes[0];
      return { user, house, slime, created: false };
    }
    house = await players.createHouse(db, userId);
    const spawn = await world.getRandomSpawnCell(db, random);
    const slime = await players.createSlime(db, {
      houseId: house.id,
      name: await uniqueRandomName(db, language, random),
      q: spawn.q,
      r: spawn.r
    });
    await players.setSelectedSlime(db, userId, slime.id);
    await require('./worldFeedService').onNewHouse(db, slime); // летопись: новый род (GDD §8.2.3)
    // Пробное вдохновение — первому слайму, один раз на игрока (GDD §7.1).
    const { createInspirationService } = require('./inspirationService');
    await createInspirationService({ database, clock: { now: () => new Date() } }).grantTrial(db, userId, slime);
    // Первая сводка — по расписанию (у старых игроков её ставит worker при запуске).
    const { createDigestService } = require('./digestService');
    await createDigestService({ database, clock: { now: () => new Date() } }).reschedule(db, userId);
    return { user, house, slime, created: true };
  });
}

/**
 * Дать слайму новое случайное стартовое имя (админ-команда для стенда).
 * @returns {string} новое имя
 */
async function rerollSlimeName(database, slimeId, language, random = Math.random) {
  for (let i = 0; i < NAME_ATTEMPTS; i++) {
    const name = await uniqueRandomName(database, language, random);
    if (await players.renameSlime(database, slimeId, name)) return name;
  }
  throw new Error('[PLAYER] Не удалось подобрать уникальное имя слайма');
}

/** Проверить имя слайма. @returns {string|null} очищенное имя или null */
function normalizeSlimeName(raw) {
  const name = String(raw || '').replace(/\s+/g, ' ').trim();
  if (name.length < SLIME_NAME.minLength || name.length > SLIME_NAME.maxLength) return null;
  if (!/^[\p{L}\p{N} '\-]+$/u.test(name)) return null;
  return name;
}

module.exports = { ensurePlayer, normalizeSlimeName, randomSlimeName, uniqueRandomName, rerollSlimeName };
