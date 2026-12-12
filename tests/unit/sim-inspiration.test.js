const insp = require('../../src/sim/inspiration');

const NOW = new Date('2026-12-08T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

describe('вдохновение: правила (техдизайн слоя 5)', () => {
  const prevMode = process.env.INSPIRATION_MODE;
  beforeEach(() => { delete process.env.INSPIRATION_MODE; });
  afterAll(() => { if (prevMode !== undefined) process.env.INSPIRATION_MODE = prevMode; });

  test('активно до inspired_until; на тесте — всегда', () => {
    expect(insp.isActive({ inspired_until: new Date(NOW.getTime() + 1000) }, NOW)).toBe(true);
    expect(insp.isActive({ inspired_until: NOW }, NOW)).toBe(false);
    expect(insp.isActive({ inspired_until: null }, NOW)).toBe(false);
    process.env.INSPIRATION_MODE = 'test';
    expect(insp.isActive({ inspired_until: null }, NOW)).toBe(true);
  });

  test('активация поверх активного добавляет срок к концу, после истечения — от сейчас', () => {
    const until = new Date(NOW.getTime() + 3 * DAY);
    expect(insp.extendUntil(until, NOW, 7).getTime()).toBe(NOW.getTime() + 10 * DAY);
    expect(insp.extendUntil(new Date(NOW.getTime() - DAY), NOW, 1).getTime()).toBe(NOW.getTime() + DAY);
    expect(insp.extendUntil(null, NOW, 30).getTime()).toBe(NOW.getTime() + 30 * DAY);
  });

  test('напоминание: за 24 ч, у короткого — за 2 ч', () => {
    expect(insp.warnAt(new Date(NOW.getTime() + 7 * DAY), NOW).getTime()).toBe(NOW.getTime() + 6 * DAY);
    expect(insp.warnAt(new Date(NOW.getTime() + DAY), NOW).getTime()).toBe(NOW.getTime() + DAY - 2 * 3600 * 1000);
    expect(insp.warnAt(new Date(NOW.getTime() + 3600 * 1000), NOW)).toBeNull();
  });

  test('автопродление берёт самый долгий предмет из запаса', () => {
    expect(insp.pickAutoRenewItem([{ type_key: 'inspiration_1d', quantity: 3 }, { type_key: 'inspiration_7d', quantity: 1 }])).toBe('inspiration_7d');
    expect(insp.pickAutoRenewItem([{ type_key: 'inspiration_30d', quantity: 0 }])).toBeNull();
    expect(insp.pickAutoRenewItem([])).toBeNull();
  });

  test('порог нового слайма: 3 освоения и вдохновение из предмета у всех', () => {
    const active = new Date(NOW.getTime() + DAY);
    const slimes = [{ name: 'А', inspired_until: active, inspiration_source: 'item' }, { name: 'Б', inspired_until: active, inspiration_source: 'trial' }];
    expect(insp.nextSlimeStatus({ slimes, lastMastered: 3, now: NOW })).toMatchObject({ ok: false, notInspired: ['Б'] });
    slimes[1].inspiration_source = 'item';
    expect(insp.nextSlimeStatus({ slimes, lastMastered: 2, now: NOW })).toMatchObject({ ok: false, mastered: 2, need: 3 });
    expect(insp.nextSlimeStatus({ slimes, lastMastered: 3, now: NOW }).ok).toBe(true);
    process.env.INSPIRATION_MODE = 'test';
    expect(insp.nextSlimeStatus({ slimes: [{ name: 'В', inspired_until: null }], lastMastered: 3, now: NOW }).ok).toBe(true);
    // Предел рода на время теста (GDD §3.1): при 20 слаймах — full, нового нет даже с порогом.
    const { NEXT_SLIME } = require('../../src/constants/inspiration');
    const many = Array.from({ length: NEXT_SLIME.maxSlimes }, (_, i) => ({ name: `С${i}`, inspired_until: null }));
    expect(insp.nextSlimeStatus({ slimes: many, lastMastered: 3, now: NOW })).toMatchObject({ ok: false, full: true, max: NEXT_SLIME.maxSlimes, count: NEXT_SLIME.maxSlimes });
    expect(insp.nextSlimeStatus({ slimes: many.slice(1), lastMastered: 3, now: NOW })).toMatchObject({ ok: true, full: false });
  });
});
