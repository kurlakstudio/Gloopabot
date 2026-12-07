'use strict';

const { InlineKeyboard } = require('grammy');

// Кнопки направлений — роза из 6 гексовых направлений вокруг кнопки «Стоп» (GDD §15.5).
const ARROWS = { nw: '↖', ne: '↗', w: '←', e: '→', sw: '↙', se: '↘' };

/**
 * @param {{busy:boolean, fighting?:boolean}} state busy — есть занятие, которое можно остановить
 * (путь, добыча, сон…); fighting — идёт бой (кнопка вернуться к бою).
 */
function slimeScreenKeyboard(t, { busy, fighting = false }) {
  const kb = new InlineKeyboard();
  if (fighting) kb.text(t('fight.btn_back'), 'f:view').row();
  return kb
    .text(ARROWS.nw, 's:mv:nw').text(ARROWS.ne, 's:mv:ne').row()
    .text(ARROWS.w, 's:mv:w')
    .text(busy ? t('slime.btn_stop') : '·', busy ? 's:stop' : 's:refresh')
    .text(ARROWS.e, 's:mv:e').row()
    .text(ARROWS.sw, 's:mv:sw').text(ARROWS.se, 's:mv:se').row()
    .text(t('action.btn_menu'), 'a:menu').text(t('action.btn_inventory'), 'a:inv').row()
    .text(t('action.btn_cook'), 'a:cook').text(t('action.btn_gear'), 'a:gear').row()
    .text(t('action.btn_skills'), 'a:skills').row()
    .text(t('slime.btn_goto'), 's:goto').text(t('slime.btn_refresh'), 's:refresh').row()
    .text(t('slime.btn_rename'), 's:rename');
}

/** «Идти к…»: стартовая зона и территории текущего района. */
function gotoKeyboard(t, territories, lang) {
  const kb = new InlineKeyboard().text(t('slime.goto_starter'), 's:goto:start').row();
  for (const tr of territories) {
    kb.text(lang === 'en' ? tr.name_en : tr.name_ru, `s:goto:t:${tr.id}`).row();
  }
  return kb.text(t('common.back'), 's:refresh');
}

module.exports = { slimeScreenKeyboard, gotoKeyboard, ARROWS };
