'use strict';

const { ACTIVE_INDICATOR, SECTIONS, SECTION_ORDER } = require('../constants/menu');

/**
 * Постоянная клавиатура главного меню (как getMainKeyboard в Farm-tg).
 * @param {string|null} active ключ открытого раздела — его кнопка с маркером 🔸
 */
function mainKeyboard(active = null) {
  return {
    keyboard: [SECTION_ORDER.map((key) => ({
      text: key === active ? `${ACTIVE_INDICATOR}${SECTIONS[key]}` : SECTIONS[key]
    }))],
    resize_keyboard: true,
    one_time_keyboard: false,
    is_persistent: true
  };
}

module.exports = { mainKeyboard };
