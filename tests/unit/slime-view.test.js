// Read-модель слайма (GDD §13.8): занятие — вид, начало, длительность, конец, цель.
const { activityOf, statusOf } = require('../../src/views/slimeView');

describe('activityOf', () => {
  test('без дела — null; сбор — ends_at и цель-ресурс', () => {
    expect(activityOf(null)).toBeNull();
    const a = activityOf({ type: 'gather', resource: 'berries', started_at: '2026-12-12T10:00:00.000Z', minutes: 30 });
    expect(a).toMatchObject({ type: 'gather', target: 'berries', minutes: 30, ends_at: '2026-12-12T10:30:00.000Z' });
  });

  test('переход — цель-клетка и next_at; гибель — конец по revive_at', () => {
    expect(activityOf({ type: 'move', target: { q: 1, r: 2 }, next_at: 'x', dir: 'ne' })).toMatchObject({ type: 'move', target: { q: 1, r: 2 }, next_at: 'x', textKey: 'slime.moving_step', params: { dir: { key: 'dir.ne' } } });
    expect(activityOf({ type: 'dead', revive_at: '2026-12-12T11:00:00.000Z' }).ends_at).toBe('2026-12-12T11:00:00.000Z');
  });
});

describe('statusOf', () => {
  test('погибший — здоровье 0; числа целые', () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const slime = { state: 'dead', hp: 50, hp_at: now, stamina: 7.9, stamina_at: now, fatigue: '12.6', food_slots: [] };
    expect(statusOf(slime, now)).toMatchObject({ hp: 0, stamina: 7, fatigue: 13, food: 0, exhausted: false });
  });
});

describe('ключ строки занятия', () => {
  test('сбор, ремесло (готовка/мастерство), переход — ключи как у бота, параметры — ссылки на локаль', () => {
    expect(activityOf({ type: 'gather', resource: 'berries' })).toMatchObject({ textKey: 'slime.gathering', params: { resource: { key: 'item.berries' } } });
    expect(activityOf({ type: 'craft', recipe: 'berry_jam' }).textKey).toMatch(/^slime\.(crafting|making)$/);
    expect(activityOf({ type: 'move', path: [{ q: 0, r: 0 }, { q: 1, r: 0 }], step: 1, target: { q: 1, r: 0 } })).toMatchObject({ textKey: 'slime.moving_cell', params: { steps: 1 } });
    expect(activityOf({ type: 'sleep', shelter: true }).textKey).toBe('slime.sleeping_shelter');
  });
});
