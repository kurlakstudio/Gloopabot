'use strict';

// /admin_arrive (проверка указа «🏗 Стройка» на стенде 2026-12-21) — без базы.

jest.mock('../../src/repositories/players', () => ({ getSlime: jest.fn(), updateSlimeState: jest.fn(async () => {}) }));
jest.mock('../../src/repositories/events', () => ({ cancelEvent: jest.fn(async () => {}), addJournalEntry: jest.fn(async () => {}) }));
jest.mock('../../src/repositories/world', () => ({ getCellInfo: jest.fn(async () => ({ territory_id: 8 })) }));
jest.mock('../../src/services/afkService', () => ({ scheduleThink: jest.fn(async () => {}) }));
const players = require('../../src/repositories/players');
const events = require('../../src/repositories/events');
const { scheduleThink } = require('../../src/services/afkService');
const { finishMove } = require('../../src/services/adminArriveService');

const NOW = new Date('2026-12-21T10:00:00Z');
const moving = (extra = {}) => ({
  id: 5, house_id: 3, state: 'alive', q: 21, r: 33, activity_event_id: 99,
  activity: { type: 'move', path: [{ q: 22, r: 33 }, { q: 23, r: 33 }], step: 0, target: { q: 23, r: 33 } }, ...extra
});

describe('/admin_arrive', () => {
  beforeEach(() => jest.clearAllMocks());

  test('нет слайма, погиб, не в пути, занят другим — отказ, ничего не меняет', async () => {
    players.getSlime.mockResolvedValueOnce(null);
    expect(await finishMove({}, 5, NOW)).toEqual({ ok: false, reason: 'no_slime' });
    players.getSlime.mockResolvedValueOnce(moving({ state: 'dead' }));
    expect(await finishMove({}, 5, NOW)).toEqual({ ok: false, reason: 'dead' });
    players.getSlime.mockResolvedValueOnce(moving({ activity: null }));
    expect(await finishMove({}, 5, NOW)).toEqual({ ok: false, reason: 'not_moving' });
    players.getSlime.mockResolvedValueOnce(moving({ activity: { type: 'build' } }));
    expect(await finishMove({}, 5, NOW)).toEqual({ ok: false, reason: 'not_moving' });
    expect(players.updateSlimeState).not.toHaveBeenCalled();
    expect(events.cancelEvent).not.toHaveBeenCalled();
  });

  test('в пути — слайм на последней клетке пути, шаг снят, «пришёл» в журнале; руками — без «думать»', async () => {
    players.getSlime.mockResolvedValueOnce(moving());
    const r = await finishMove({}, 5, NOW);
    expect(r).toEqual({ ok: true, cell: { q: 23, r: 33 }, from: { q: 21, r: 33 }, auto: false });
    expect(events.cancelEvent).toHaveBeenCalledWith({}, 99);
    expect(players.updateSlimeState).toHaveBeenCalledWith({}, 5, { q: 23, r: 33, activity: null, activityEventId: null });
    expect(events.addJournalEntry).toHaveBeenCalledWith({}, expect.objectContaining({ type: 'move.arrived', params: { q: 23, r: 33, territoryId: 8 } }));
    expect(scheduleThink).not.toHaveBeenCalled();
  });

  test('в АФК — сразу думает дальше', async () => {
    players.getSlime.mockResolvedValueOnce(moving({ afk: true }));
    expect(await finishMove({}, 5, NOW)).toMatchObject({ ok: true, auto: true });
    expect(scheduleThink).toHaveBeenCalledWith({}, 5, NOW);
  });
});
