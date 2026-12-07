'use strict';

// Главное меню: 5 постоянных кнопок внизу (техдизайн слоя 3, §13; как в Farm-tg).
// У открытого раздела — маркер 🔸.

const ACTIVE_INDICATOR = '🔸';

const SECTIONS = Object.freeze({
  slime: '🟢',
  map: '🗺',
  work: '🔨',
  items: '🎒',
  afk: '🧠'
});

const SECTION_ORDER = Object.freeze(['slime', 'map', 'work', 'items', 'afk']);

module.exports = { ACTIVE_INDICATOR, SECTIONS, SECTION_ORDER };
