import { loadPending, savePending } from './BuildPanel';

// Этап D: отложенная закладка «по приходу» живёт в браузере и переживает перезагрузку.
describe('отложенная закладка', () => {
  test('сохранить → прочитать → убрать; мусор в хранилище — нет закладки', () => {
    savePending({ slimeId: 3, kind: 'manor', q: 1, r: -2, xy: { x: 17, y: 13 } });
    expect(loadPending()).toEqual({ slimeId: 3, kind: 'manor', q: 1, r: -2, xy: { x: 17, y: 13 } });
    savePending(null);
    expect(loadPending()).toBeNull();
    localStorage.setItem('gloopa_pending_site', '{oops');
    expect(loadPending()).toBeNull();
    localStorage.setItem('gloopa_pending_site', '{"slimeId":1}');
    expect(loadPending()).toBeNull();
  });
});
