// Присяга, приглашение и союз — по имени рода, а не слайма (замечание владельца 2026-12-12).
const ru = require('../../src/locales/ru.json');
const en = require('../../src/locales/en.json');

describe('подсказки ввода рода в «👑 Стране»', () => {
  test.each(['prompt_oath', 'prompt_invite', 'prompt_alliance'])('%s просит имя рода', (key) => {
    expect(ru.realm[key]).toMatch(/имя рода/);
    expect(ru.realm[key]).not.toMatch(/слайм/);
    expect(en.realm[key]).toMatch(/name of the house/);
    expect(en.realm[key]).not.toMatch(/slime/);
  });

  test('ошибка «не найден» — про род', () => {
    expect(ru.realm.error_not_found).toBe('Род с таким именем не найден.');
    expect(en.realm.error_not_found).toBe('No house with that name.');
  });
});
