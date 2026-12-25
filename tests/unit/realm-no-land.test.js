'use strict';

// Страна начинается с земли (GDD §3.8.4; баг 2026-12-11: новичок без усадьбы назвал «страну»).
// С рыцарем (2026-12-12): присягают барону или выше, зовут вассалов барон или выше — по hasTitle;
// союз — по hasRealm. В этом тесте титул есть у тех же родов, что и страна.

jest.mock('../../src/repositories/realm', () => ({
  hasRealm: jest.fn(),
  hasTitle: jest.fn(),
  getHouse: jest.fn(async (db, id) => ({ id, liege_house_id: null })),
  liegeChain: jest.fn(async () => []),
  houseLabel: jest.fn(async () => 'Род'),
  houseLabelParam: jest.fn(async () => 'Род')
}));
jest.mock('../../src/repositories/events', () => ({ enqueueMessage: jest.fn() }));

const realm = require('../../src/repositories/realm');
const realmService = require('../../src/services/realmService');

// Ни союза, ни такого же предложения ещё нет — эти выборки пусты.
const db = { query: jest.fn(async (sql) => ({ rows: /FROM alliances|^SELECT 1 FROM realm_invites/.test(sql) ? [] : [{ id: 1, user_id: 1 }] })) };
const withRealm = (ids) => {
  realm.hasRealm.mockImplementation(async (_db, id) => ids.includes(id));
  realm.hasTitle.mockImplementation(async (_db, id) => ids.includes(id));
};

describe('realmService.propose: страна нужна', () => {
  beforeEach(() => jest.clearAllMocks());

  test('присяга безземельному роду — нельзя; роду со страной — можно (и безземельному просящему)', async () => {
    withRealm([]);
    await expect(realmService.propose(db, 1, 2, 'oath')).rejects.toMatchObject({ code: 'target_no_title' });
    withRealm([2]);
    await expect(realmService.propose(db, 1, 2, 'oath')).resolves.toBeDefined();
  });

  test('звать в вассалы — только со своей страной; зовут и безземельного', async () => {
    withRealm([]);
    await expect(realmService.propose(db, 1, 2, 'invite')).rejects.toMatchObject({ code: 'no_title' });
    withRealm([1]);
    await expect(realmService.propose(db, 1, 2, 'invite')).resolves.toBeDefined();
  });

  test('союз — у обоих должна быть страна', async () => {
    withRealm([2]);
    await expect(realmService.propose(db, 1, 2, 'alliance')).rejects.toMatchObject({ code: 'no_realm' });
    withRealm([1]);
    await expect(realmService.propose(db, 1, 2, 'alliance')).rejects.toMatchObject({ code: 'target_no_realm' });
    withRealm([1, 2]);
    await expect(realmService.propose(db, 1, 2, 'alliance')).resolves.toBeDefined();
  });

  test('регрессия: сам себе и несуществующий род — прежние ошибки раньше проверки страны', async () => {
    withRealm([]);
    await expect(realmService.propose(db, 1, null, 'oath')).rejects.toMatchObject({ code: 'not_found' });
    await expect(realmService.propose(db, 1, 1, 'invite')).rejects.toMatchObject({ code: 'self' });
  });
});

describe('realmService.propose: кто кому (баг 2026-12-23: союз отвечал сам предложивший)', () => {
  beforeEach(() => { jest.clearAllMocks(); withRealm([1, 2]); });
  const insertArgs = () => db.query.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO realm_invites'))[1];

  test('союз: предложивший — vassal_house_id, адресат (отвечает) — liege_house_id', async () => {
    await realmService.propose(db, 1, 2, 'alliance');
    expect(insertArgs()).toEqual([1, 2, 'alliance']);
  });

  test('регрессия: присяга — from вассал; приглашение — from господин', async () => {
    await realmService.propose(db, 1, 2, 'oath');
    expect(insertArgs()).toEqual([1, 2, 'oath']);
    jest.clearAllMocks();
    await realmService.propose(db, 1, 2, 'invite');
    expect(insertArgs()).toEqual([2, 1, 'invite']);
  });
});
