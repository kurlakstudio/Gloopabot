import { describe, it, expect } from 'vitest';
import { onlyBlock } from './fightStamina';
import ru from '../../../src/locales/ru.json';
import en from '../../../src/locales/en.json';

describe('onlyBlock — силы только на блок', () => {
  const cost = { melee: 5, ranged: 5 };
  it('меньше цены атаки — только блок', () => {
    expect(onlyBlock(4.9, cost)).toBe(true);
    expect(onlyBlock(0, cost)).toBe(true);
  });
  it('хватает на атаку — нет', () => {
    expect(onlyBlock(5, cost)).toBe(false);
    expect(onlyBlock(50, cost)).toBe(false);
  });
  it('без цен (старый ответ сервера) — нет', () => {
    expect(onlyBlock(0, undefined)).toBe(false);
  });
  it('тексты экрана боя есть в обоих языках', () => {
    for (const l of [ru, en]) {
      expect(l.fight.bars_stamina).toContain('{{stamina}}');
      expect(l.fight.no_stamina).toContain('{{action}}');
      expect(l.fight.low_stamina).toContain('{{attack}}');
    }
  });
});
