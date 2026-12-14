'use strict';

// «Поручения» за помощь чужой стройке (GDD §5.2): только чужая стройка, освоение — только вручную.

jest.mock('../../src/services/practice', () => ({ practice: jest.fn(async () => ({ practice: 1 })) }));
const { practice } = require('../../src/services/practice');
const { practiceHelp } = require('../../src/services/buildHelpService');
const { SKILLS } = require('../../src/constants/skills');

const now = new Date('2026-12-13T12:00:00Z');
const site = { id: 1, house_id: 10, kind: 'hut' };

beforeEach(() => practice.mockClear());

test('навык «Поручения» — в ветке «Социалка»', () => {
  expect(SKILLS.questing.branch).toBe('social');
});

test('своя стройка — без практики', async () => {
  expect(await practiceHelp({}, site, { id: 5, house_id: 10 }, now)).toBeNull();
  expect(practice).not.toHaveBeenCalled();
});

test('чужая стройка вручную — одно действие «Поручений», с освоением', async () => {
  const helper = { id: 5, house_id: 11, afk: false, autoplay_since: null };
  await practiceHelp('db', site, helper, now);
  expect(practice).toHaveBeenCalledTimes(1);
  expect(practice).toHaveBeenCalledWith('db', helper, 'questing', { manual: true, now });
});

test('чужая стройка в АФК или самоиграйке — практика без освоения', async () => {
  await practiceHelp('db', site, { id: 5, house_id: 11, afk: true }, now);
  await practiceHelp('db', site, { id: 6, house_id: 11, autoplay_since: now }, now);
  expect(practice.mock.calls.map((c) => c[3].manual)).toEqual([false, false]);
});

test('нет стройки или помощника — ничего', async () => {
  expect(await practiceHelp({}, null, { id: 5, house_id: 11 }, now)).toBeNull();
  expect(await practiceHelp({}, site, null, now)).toBeNull();
  expect(practice).not.toHaveBeenCalled();
});
