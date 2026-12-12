'use strict';

const { parseQuantity } = require('../../src/handlers/item-view');

describe('parseQuantity — число, написанное игроком (склад: «✏️ Сколько?»)', () => {
  test('целое больше нуля, пробелы по краям не мешают', () => {
    expect(parseQuantity('5')).toBe(5);
    expect(parseQuantity(' 42 ')).toBe(42);
    expect(parseQuantity('007')).toBe(7);
  });
  test('ноль, дроби, минусы, слова и пустое — null', () => {
    for (const bad of ['0', '-3', '2.5', '1e3', 'пять', '', '   ', '5 штук', null, undefined, '1234567890']) {
      expect(parseQuantity(bad)).toBeNull();
    }
  });
});
