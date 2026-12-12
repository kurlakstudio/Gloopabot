const pvp = require('../../src/sim/pvp');

const side = (action, extra = {}) => ({ action, practice: 0, weaponBonus: 0, armor: 0, stamina: 50, ...extra });

describe('бой слайма со слаймом (слой 8c)', () => {
  test('треугольник: натиск сильнее блока, оба бьют', () => {
    const r = pvp.resolvePvpRound(side('melee'), side('block'));
    expect(r.toB).toBeGreaterThan(r.toA);
    expect(r.aSpent).toBe(5);
    expect(r.bSpent).toBe(2);
  });

  test('бегущий не бьёт; без выносливости — только блок; броня снижает урон', () => {
    const r = pvp.resolvePvpRound(side('flee'), side('ranged'));
    expect(r.toB).toBe(0);
    expect(r.toA).toBeGreaterThan(0);
    expect(pvp.resolvePvpRound(side('melee', { stamina: 0 }), side('block')).aAction).toBe('block');
    const plain = pvp.resolvePvpRound(side('melee'), side('melee')).toB;
    expect(pvp.resolvePvpRound(side('melee'), side('melee', { armor: 3 })).toB).toBe(plain - 3);
  });

  test('АФК бьёт то, что сильнее прошлого хода соперника', () => {
    expect(pvp.autoAction(null)).toBe('block');
    expect(pvp.autoAction('block')).toBe('melee');
    expect(pvp.autoAction('melee')).toBe('ranged');
    expect(pvp.autoAction('ranged')).toBe('block');
  });

  test('защита после бегства (GDD §6.3.1): 60 секунд, остаток — вверх до секунды; нет срока или прошёл — 0', () => {
    expect(pvp.FLEE_PROTECTION_SECONDS).toBe(60);
    const now = new Date('2026-12-12T12:00:00Z');
    expect(pvp.fleeProtectionLeft(null, now)).toBe(0);
    expect(pvp.fleeProtectionLeft(new Date(now.getTime() + 60000), now)).toBe(60);
    expect(pvp.fleeProtectionLeft(new Date(now.getTime() + 500).toISOString(), now)).toBe(1);
    expect(pvp.fleeProtectionLeft(now, now)).toBe(0);
    expect(pvp.fleeProtectionLeft(new Date(now.getTime() - 1000), now)).toBe(0);
  });
});
