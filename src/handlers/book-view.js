'use strict';

// Строка книги для 🎒 и экрана «📚 Книги» (GDD §5.1.2; слой 8a).

const { escapeHtml } = require('../utils/html');
const { MILESTONES } = require('../constants/skills');

/** «📖 Собирательство · веха 100 · автор Буль (переписал Тягучик)». */
function bookLine(t, attrs) {
  const copy = attrs.copyist ? t('book.copied_by', { name: escapeHtml(attrs.copyist) }) : '';
  return t('book.line', {
    skill: t(`skill.${attrs.skill}`), milestone: MILESTONES[attrs.milestone], author: escapeHtml(attrs.author || '?'), copy
  });
}

module.exports = { bookLine };
