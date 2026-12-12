'use strict';

const { ACTIVE_INDICATOR, SECTIONS, SECTION_ORDER } = require('../constants/menu');

/**
 * Постоянная клавиатура главного меню (как getMainKeyboard в Farm-tg).
 * @param {string|null} active ключ открытого раздела — его кнопка с маркером 🔸
 * @param {(key) => string} [word] режим для незрячих (GDD §8.4): подпись раздела словом рядом со значком
 * @param {string[]} [sections] видимые разделы — новичку меню открывается поэтапно (GDD §9.4)
 */
function mainKeyboard(active = null, word = null, sections = SECTION_ORDER) {
  const label = (key) => (word ? `${SECTIONS[key]} ${word(key)}` : SECTIONS[key]);
  const rows = SECTION_ORDER.filter((key) => sections.includes(key))
    .map((key) => ({ text: key === active ? `${ACTIVE_INDICATOR}${label(key)}` : label(key) }));
  return {
    // Со словами пять кнопок в ряд не влезают — по две-три в ряд.
    keyboard: word ? [rows.slice(0, 3), rows.slice(3)] : [rows],
    resize_keyboard: true,
    one_time_keyboard: false,
    is_persistent: true
  };
}

module.exports = { mainKeyboard };
