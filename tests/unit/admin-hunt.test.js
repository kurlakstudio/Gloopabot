'use strict';

// /admin_temperament и /admin_game_out (стенд, баг 2026-12-12): разбор аргументов, повтор — «уже».

jest.mock('../../src/repositories/reserves', () => ({
  lockReserve: jest.fn(), listAliveBosses: jest.fn(), setReserve: jest.fn(), spawnBoss: jest.fn(), takeKills: jest.fn().mockResolvedValue([]), markDefeated: jest.fn()
}));
const reserves = require('../../src/repositories/reserves');
const { parseTemperament, parseGameOut, setTemperament, setGameOut } = require('../../src/services/adminHuntService');

const now = new Date('2026-12-12T10:00:00Z');
const dbWith = (rows) => ({ query: jest.fn().mockResolvedValue({ rows }) });

describe('adminHuntService: аргументы', () => {
  test('характер — ключ из списка, иначе null', () => {
    expect(parseTemperament(' Brawler ')).toBe('brawler');
    expect(parseTemperament('')).toBeNull();
    expect(parseTemperament('hero')).toBeNull();
  });
  test('game_out: пусто — выбить, off — вернуть, прочее — null', () => {
    expect(parseGameOut('')).toBe('out');
    expect(parseGameOut('OFF')).toBe('off');
    expect(parseGameOut('on')).toBeNull();
  });
});

describe('adminHuntService.setTemperament', () => {
  test('меняет, повтор — «уже», нет слайма — отказ', async () => {
    const db = dbWith([{ temperament: 'glutton' }]);
    expect(await setTemperament(db, 7, 'brawler')).toEqual({ ok: true, already: false });
    expect(db.query).toHaveBeenLastCalledWith('UPDATE slimes SET temperament = $2 WHERE id = $1', [7, 'brawler']);
    expect(await setTemperament(dbWith([{ temperament: 'brawler' }]), 7, 'brawler')).toEqual({ ok: true, already: true });
    expect(await setTemperament(dbWith([]), 7, 'brawler')).toEqual({ ok: false, reason: 'no_slime' });
  });
});

describe('adminHuntService.setGameOut', () => {
  beforeEach(() => jest.clearAllMocks());
  const cell = (starter = true) => dbWith([{ territory_id: 5, is_starter_zone: starter }]);

  test('выбить: запас 0 и вожак (в стартовой зоне — молодой); повтор — «уже», второго вожака нет', async () => {
    reserves.lockReserve.mockResolvedValue({ amount: 8, max: 16 });
    reserves.listAliveBosses.mockResolvedValue([]);
    expect(await setGameOut(cell(), 7, 'out', now)).toEqual({ ok: true, already: false, territoryId: 5, boss: 'pack_leader_young' });
    expect(reserves.setReserve).toHaveBeenCalledWith(expect.anything(), 5, 'game', 0, { depletedAt: now });
    expect(reserves.spawnBoss).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ territoryId: 5, resource: 'game', bossKey: 'pack_leader_young' }));

    jest.clearAllMocks();
    reserves.lockReserve.mockResolvedValue({ amount: 0, max: 16 });
    reserves.listAliveBosses.mockResolvedValue([{ id: 3, resource: 'game', boss_key: 'pack_leader_young' }]);
    expect(await setGameOut(cell(), 7, 'out', now)).toEqual({ ok: true, already: true, territoryId: 5, boss: 'pack_leader_young' });
    expect(reserves.setReserve).not.toHaveBeenCalled();
    expect(reserves.spawnBoss).not.toHaveBeenCalled();
  });

  test('вернуть: запас полный, живой вожак снят; уже полный — «уже»', async () => {
    reserves.lockReserve.mockResolvedValue({ amount: 0, max: 16 });
    reserves.listAliveBosses.mockResolvedValue([{ id: 3, resource: 'game', boss_key: 'pack_leader' }]);
    expect(await setGameOut(cell(false), 7, 'off', now)).toEqual({ ok: true, already: false, territoryId: 5 });
    expect(reserves.setReserve).toHaveBeenCalledWith(expect.anything(), 5, 'game', 16);
    expect(reserves.markDefeated).toHaveBeenCalledWith(expect.anything(), 3, now);

    jest.clearAllMocks();
    reserves.lockReserve.mockResolvedValue({ amount: 16, max: 16 });
    reserves.listAliveBosses.mockResolvedValue([]);
    expect(await setGameOut(cell(false), 7, 'off', now)).toEqual({ ok: true, already: true, territoryId: 5 });
    expect(reserves.setReserve).not.toHaveBeenCalled();
  });

  test('отказы: нет слайма; на территории нет угодий (или клетка ничья)', async () => {
    expect(await setGameOut(dbWith([]), 7, 'out', now)).toEqual({ ok: false, reason: 'no_slime' });
    reserves.lockReserve.mockResolvedValue(null);
    expect(await setGameOut(cell(), 7, 'out', now)).toEqual({ ok: false, reason: 'no_game' });
    expect(await setGameOut(dbWith([{ territory_id: null }]), 7, 'out', now)).toEqual({ ok: false, reason: 'no_game' });
  });
});
