// Серенада Менестреля (GDD §3.5.7): адресату — один из 30 вариантов сообщения.
// Пожелание игрока 2026-12-13: «Вот тут тоже надо 30 разных шуток» — была одна фраза на все серенады.
const { serenadePayload } = require('../../src/services/afkService');
const { renderMessage } = require('../../src/worker/sender');
const ru = require('../../src/locales/ru.json');
const en = require('../../src/locales/en.json');

const singer = { name: 'Лесной Огурец 9313', emoji: '🎵' };
const target = { id: 5, name: '💥 Плевака' };

describe('Серенада: варианты сообщения', () => {
  test('30 вариантов, RU и EN парами, без повторов', () => {
    for (const loc of [ru, en]) {
      const pool = loc.autoplay_serenade;
      expect(pool).toHaveLength(30);
      expect(new Set(pool).size).toBe(30);
    }
  });

  test.each(['ru', 'en'])('%s: каждый вариант — певец, род и адресат без пустых подстановок', (lang) => {
    const seen = new Set();
    for (let i = 0; i < 30; i++) {
      const p = serenadePayload(singer, 'Слизерин', target, () => i / 1e6);
      const text = renderMessage(p, lang);
      expect(text).not.toMatch(/\{\{|\}\}/);
      expect(text.startsWith(lang === 'ru'
        ? '🎵 🎵 Лесной Огурец 9313 из рода «Слизерин» '
        : '🎵 🎵 Лесной Огурец 9313 of house “Слизерин” ')).toBe(true);
      expect(text).toContain('💥 Плевака');
      seen.add(text);
    }
    expect(seen.size).toBe(30);
  });

  test('род зовут как певца — «из рода …» не повторяет имя', () => {
    const p = serenadePayload({ name: 'Лесной Огурец 9313' }, 'Лесной Огурец 9313', target, () => 0);
    expect(renderMessage(p, 'ru')).toBe(`🎵 Лесной Огурец 9313 ${ru.autoplay_serenade[0].split('{{from}} ')[1].replace(/\{\{name\}\}/g, '💥 Плевака')}`);
    expect(renderMessage(p, 'ru')).not.toContain('из рода');
  });

  test('без названия рода — тоже без «из рода»', () => {
    expect(renderMessage(serenadePayload({ name: 'Капля' }, undefined, target, () => 0), 'en')).not.toContain('of house');
  });

  test('регрессия: старое сообщение autoplay.serenade из очереди отрисовывается как прежде', () => {
    const text = renderMessage({ key: 'autoplay.serenade', params: { singer: '⚔️ Воин', house: 'Слизерин', name: 'Лесник' } }, 'ru');
    expect(text).toBe('🎵 ⚔️ Воин из рода «Слизерин» забрёл к вашему Лесник и спел ему серенаду. Фальшиво. Лесник плакал — то ли от чувств, то ли от звука.');
  });

  test('регрессия: параметр-ключ без params переводится как раньше', () => {
    const text = renderMessage({ key: 'autoplay.serenade_variant', params: { joke: { key: 'autoplay.serenade_from' } } }, 'ru');
    expect(text).toBe(' из рода «{{house}}»');
  });
});
