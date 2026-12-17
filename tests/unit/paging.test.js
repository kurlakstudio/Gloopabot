'use strict';

const { pageOf, pageSuffix } = require('../../src/handlers/paging');

describe('pageOf — постраничный срез (баг склада усадьбы 2026-12-16)', () => {
  const list = Array.from({ length: 20 }, (_, i) => i);

  test('страницы по size, последняя неполная', () => {
    expect(pageOf(list, 0, 8)).toEqual({ items: [0, 1, 2, 3, 4, 5, 6, 7], page: 0, pages: 3 });
    expect(pageOf(list, 2, 8)).toEqual({ items: [16, 17, 18, 19], page: 2, pages: 3 });
  });

  test('номер за краем и мусор — прижимаются', () => {
    expect(pageOf(list, 99, 8).page).toBe(2);
    expect(pageOf(list, -3, 8).page).toBe(0);
    expect(pageOf(list, undefined, 8).page).toBe(0);
    expect(pageOf(list, '1', 8).page).toBe(1);
  });

  test('пустой и короткий список — одна страница', () => {
    expect(pageOf([], 0, 8)).toEqual({ items: [], page: 0, pages: 1 });
    expect(pageOf([1, 2], 5, 8)).toEqual({ items: [1, 2], page: 0, pages: 1 });
  });

  test('хвост callback-данных: на первой странице пусто (старые кнопки)', () => {
    expect(pageSuffix(0)).toBe('');
    expect(pageSuffix(3)).toBe(':3');
  });
});
