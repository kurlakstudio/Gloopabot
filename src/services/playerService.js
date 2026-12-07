'use strict';

// Регистрация игрока: род и первый слайм в стартовой зоне (GDD §3.1, §9.2).

const players = require('../repositories/players');
const world = require('../repositories/world');
const { SLIME_NAME } = require('../constants/sim');

const DEFAULT_SLIME_NAME = { ru: 'Буль', en: 'Bloop' };

/**
 * Найти или создать игрока, род и первого слайма.
 * @returns {{ user, house, slime, created: boolean }}
 */
async function ensurePlayer(database, { userId, username, firstName, language }) {
  return database.transaction(async (db) => {
    const user = await players.upsertUser(db, { userId, username, firstName, language });
    let house = await players.getHouseByUser(db, userId);
    if (house) {
      const slimes = await players.listSlimesOfHouse(db, house.id);
      const slime = slimes.find((s) => s.id === user.selected_slime_id) || slimes[0];
      return { user, house, slime, created: false };
    }
    house = await players.createHouse(db, userId);
    const spawn = await world.getSpawnCell(db);
    const slime = await players.createSlime(db, {
      houseId: house.id,
      name: DEFAULT_SLIME_NAME[language] || DEFAULT_SLIME_NAME.ru,
      q: spawn.q,
      r: spawn.r
    });
    await players.setSelectedSlime(db, userId, slime.id);
    return { user, house, slime, created: true };
  });
}

/** Проверить имя слайма. @returns {string|null} очищенное имя или null */
function normalizeSlimeName(raw) {
  const name = String(raw || '').replace(/\s+/g, ' ').trim();
  if (name.length < SLIME_NAME.minLength || name.length > SLIME_NAME.maxLength) return null;
  if (!/^[\p{L}\p{N} '\-]+$/u.test(name)) return null;
  return name;
}

module.exports = { ensurePlayer, normalizeSlimeName, DEFAULT_SLIME_NAME };
