import { MENU, WINDOWS, WINDOW_LABEL } from '../pages/GamePage';
import { translate, type Dict } from './i18n';
import ru from '../../../src/locales/ru.json';
import en from '../../../src/locales/en.json';

// Этап B: окна поверх карты — у каждого подпись в обеих локалях; меню открывает только окна.
describe('окна игры', () => {
  test('подписи окон есть в RU и EN; меню — подмножество окон без повторов', () => {
    for (const w of WINDOWS) {
      for (const dict of [ru, en]) {
        const text = translate({ ru: dict as Dict }, 'ru', WINDOW_LABEL[w]);
        expect(text).not.toBe(WINDOW_LABEL[w]);
      }
    }
    expect(new Set(MENU).size).toBe(MENU.length);
    for (const m of MENU) expect(WINDOWS).toContain(m);
  });
});

// Этап F: телефон — одна граница в коде (голос свёрнут, окно во весь экран) и в styles.css.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PHONE_QUERY } from '../pages/GamePage';
describe('раскладка телефона', () => {
  test('PHONE_QUERY совпадает с @media раскладки телефона в styles.css', () => {
    const css = readFileSync(resolve(__dirname, '../styles.css'), 'utf8');
    expect(css).toContain(`@media ${PHONE_QUERY} {\n  .hud-voice`);
  });
});
