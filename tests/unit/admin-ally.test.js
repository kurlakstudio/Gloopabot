'use strict';

// /admin_ally (баг 2026-12-23, союз на стенде): аргументы и порядок действий сервиса.

jest.mock('../../src/repositories/realm', () => ({ hasRealm: jest.fn() }));
jest.mock('../../src/services/adminBanditService', () => ({ ensureTargetHouse: jest.fn(async () => 7) }));
jest.mock('../../src/services/adminLandService', () => ({ grantLand: jest.fn(async () => ({ status: 'already' })) }));
jest.mock('../../src/services/realmService', () => ({ propose: jest.fn() }));

const realm = require('../../src/repositories/realm');
const { grantLand } = require('../../src/services/adminLandService');
const realmService = require('../../src/services/realmService');
const { parseAllyArgs, setupAlly } = require('../../src/services/adminAllyService');

const db = { query: jest.fn(async () => ({ rows: [] })) };
const now = new Date('2026-12-23T12:00:00Z');

describe('parseAllyArgs', () => {
  test('пусто — offer; offer/off в любом регистре; прочее — null', () => {
    expect(parseAllyArgs('')).toBe('offer');
    expect(parseAllyArgs(undefined)).toBe('offer');
    expect(parseAllyArgs(' OFFER ')).toBe('offer');
    expect(parseAllyArgs('off')).toBe('off');
    expect(parseAllyArgs('on')).toBeNull();
    expect(parseAllyArgs('off 5')).toBeNull();
  });
});

describe('setupAlly', () => {
  beforeEach(() => jest.clearAllMocks());

  test('без страны у админа — no_realm, ничего не меняет', async () => {
    realm.hasRealm.mockResolvedValue(false);
    expect(await setupAlly(db, 100, 3, 'offer', now)).toEqual({ status: 'no_realm' });
    expect(db.query).not.toHaveBeenCalled();
    expect(realmService.propose).not.toHaveBeenCalled();
  });

  test('мишени негде дать страну — no_land', async () => {
    realm.hasRealm.mockResolvedValue(true);
    grantLand.mockResolvedValueOnce({ status: 'none' });
    expect(await setupAlly(db, 100, 3, 'offer', now)).toEqual({ status: 'no_land' });
    expect(realmService.propose).not.toHaveBeenCalled();
  });

  test('offer: союз пары снят, мишень предлагает союз роду админа', async () => {
    realm.hasRealm.mockResolvedValue(true);
    expect(await setupAlly(db, 100, 3, 'offer', now)).toEqual({ status: 'offered', targetHouseId: 7 });
    expect(db.query.mock.calls[0][1]).toEqual([3, 7]); // DELETE FROM alliances — пара по возрастанию
    expect(realmService.propose).toHaveBeenCalledWith(db, 7, 3, 'alliance');
  });

  test('off: только снять, без нового предложения', async () => {
    realm.hasRealm.mockResolvedValue(true);
    expect(await setupAlly(db, 100, 9, 'off', now)).toEqual({ status: 'cleared', targetHouseId: 7 });
    expect(db.query.mock.calls[0][1]).toEqual([7, 9]);
    expect(realmService.propose).not.toHaveBeenCalled();
  });
});
