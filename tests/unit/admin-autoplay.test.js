'use strict';

// /admin_stump (стенд): кого можно отправить в самоиграйку с пнём, повтор не начинает второй бой.

jest.mock('../../src/repositories/players', () => ({ getSlime: jest.fn(), setAutoplay: jest.fn() }));
const players = require('../../src/repositories/players');
const { startStumpFight } = require('../../src/services/adminAutoplayService');

describe('adminAutoplayService.startStumpFight', () => {
  const now = new Date('2026-12-12T10:00:00Z');
  const combat = { startDirectFight: jest.fn() };
  beforeEach(() => jest.clearAllMocks());
  const run = (slime) => { players.getSlime.mockResolvedValue(slime); return startStumpFight({}, combat, 7, now); };

  test('свободный слайм: самоиграйка с места и бой с пнём (АФК-тактика)', async () => {
    expect(await run({ id: 7, q: 1, r: 2, state: 'alive', afk: false, activity: null })).toEqual({ ok: true });
    expect(players.setAutoplay).toHaveBeenCalledWith({}, 7, now, { origin: { q: 1, r: 2 }, next_wander_at: null });
    expect(combat.startDirectFight).toHaveBeenCalledWith(7, 'stump', { afk: true, tactic: 'counter' });
  });

  test('повтор во время боя с пнём в самоиграйке — «уже», без второго боя', async () => {
    const r = await run({ id: 7, state: 'alive', afk: false, autoplay_since: now, activity: { type: 'fight', monster: 'stump' } });
    expect(r).toEqual({ ok: true, already: true });
    expect(combat.startDirectFight).not.toHaveBeenCalled();
  });

  test('отказы: нет слайма, погиб, АФК, занят (в т. ч. ручной бой с пнём)', async () => {
    expect(await run(null)).toEqual({ ok: false, reason: 'no_slime' });
    expect(await run({ id: 7, state: 'dead' })).toEqual({ ok: false, reason: 'dead' });
    expect(await run({ id: 7, state: 'alive', afk: true, activity: null })).toEqual({ ok: false, reason: 'afk' });
    expect(await run({ id: 7, state: 'alive', afk: false, activity: { type: 'gather' } })).toEqual({ ok: false, reason: 'busy' });
    expect(await run({ id: 7, state: 'alive', afk: false, autoplay_since: null, activity: { type: 'fight', monster: 'stump' } }))
      .toEqual({ ok: false, reason: 'busy' });
    expect(players.setAutoplay).not.toHaveBeenCalled();
    expect(combat.startDirectFight).not.toHaveBeenCalled();
  });
});
