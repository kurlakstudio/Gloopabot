'use strict';

// /admin_finish (проверка указа «🐉 Боссы» на стенде 2026-12-21) — без базы.

jest.mock('../../src/repositories/players', () => ({ getSlime: jest.fn() }));
const players = require('../../src/repositories/players');
const { finishActivity } = require('../../src/services/adminFinishService');

const NOW = new Date('2026-12-21T10:00:00Z');

describe('/admin_finish', () => {
  test('занятие — событие окончания переносится на «сейчас» (не позже прежнего)', async () => {
    const db = { query: jest.fn(async () => ({ rowCount: 1 })) };
    players.getSlime.mockResolvedValueOnce({ id: 5, activity: { type: 'craft', recipe: 'club' }, activity_event_id: 77 });
    expect(await finishActivity(db, 5, NOW)).toEqual({ ok: true, type: 'craft' });
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('LEAST(due_at, $2)'), [77, NOW]);
  });

  test('свободен, в пути, в бою, погиб, нет слайма — отказ, ничего не меняет', async () => {
    const db = { query: jest.fn() };
    players.getSlime.mockResolvedValueOnce(null);
    expect(await finishActivity(db, 5, NOW)).toEqual({ ok: false, reason: 'no_slime' });
    players.getSlime.mockResolvedValueOnce({ id: 5, activity: null });
    expect(await finishActivity(db, 5, NOW)).toEqual({ ok: false, reason: 'idle' });
    for (const type of ['move', 'fight', 'dead']) {
      players.getSlime.mockResolvedValueOnce({ id: 5, activity: { type }, activity_event_id: 3 });
      expect(await finishActivity(db, 5, NOW)).toEqual({ ok: false, reason: type });
    }
    expect(db.query).not.toHaveBeenCalled();
  });
});
