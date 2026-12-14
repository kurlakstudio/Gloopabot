'use strict';

// Постройки на переработке (GDD §3.9.4, решение владельца 2026-12-14) не закладываются, но уже
// построенные и начатые работают как раньше. Наборы, которые проверяют работу таких построек и
// закладывают их обычной стройкой, на время набора снимают с них отметку disabled.

const { BUILDINGS } = require('../../src/constants/buildings');

// Выключены задолго до переработки — остаются выключенными и в тестах.
const LONG_OFF = ['house_home', 'mint'];

function enablePausedBuildings() {
  const paused = Object.keys(BUILDINGS).filter((k) => BUILDINGS[k].disabled && !LONG_OFF.includes(k));
  beforeAll(() => { for (const k of paused) delete BUILDINGS[k].disabled; });
  afterAll(() => { for (const k of paused) BUILDINGS[k].disabled = true; });
}

module.exports = { enablePausedBuildings };
