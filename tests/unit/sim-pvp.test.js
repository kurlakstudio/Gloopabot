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
});
