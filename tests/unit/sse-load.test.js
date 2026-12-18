'use strict';

const { sseParser, pct, args } = require('../../scripts/sse-load');

// Нагрузочная проверка SSE (этап 8 веб-клиента): разбор потока и перцентили — без сети и БД.
describe('scripts/sse-load', () => {
  test('разбор SSE: события по пустой строке, куски на границе, пинги-комментарии пропускаются', () => {
    const got = [];
    const feed = sseParser((e) => got.push(e));
    feed('retry: 3000\nevent: hello\ndata: {"houseId":7}\n\n: ping\n\nevent: ho');
    feed('use\ndata: {"loadSeq":1}\n\n');
    expect(got).toEqual([{ event: 'hello', data: '{"houseId":7}' }, { event: 'house', data: '{"loadSeq":1}' }]);
  });

  test('перцентили и аргументы', () => {
    expect(pct([], 50)).toBeNull();
    expect(pct([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(pct([1, 2, 3, 4], 50)).toBe(3);
    expect(args(['node', 'x', '--clients', '500', '--url', 'http://h:1'])).toMatchObject({ clients: 500, url: 'http://h:1', events: 20 });
  });
});
