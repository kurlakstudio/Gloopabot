'use strict';

// /admin_manor_site (баг 2026-12-21 «указы по строительству игнорируют усадьбы вне территории
// страны») — без базы.

jest.mock('../../src/repositories/land', () => ({
  cellOccupied: jest.fn(async () => false),
  createBuilding: jest.fn(async (db, b) => ({ id: 77, used: {}, territory_id: b.territoryId, q: b.q, r: b.r })),
  siteStock: jest.fn(async () => ({})),
  addSiteStock: jest.fn(async () => {}),
  getTerritory: jest.fn(async (db, id) => ({ id, name_ru: 'Т', name_en: 'T' }))
}));
const land = require('../../src/repositories/land');
const { placeManorSite } = require('../../src/services/adminManorSiteService');
const { BUILDINGS } = require('../../src/constants/buildings');

const SLIME = { id: 5, house_id: 3, state: 'alive', q: 0, r: 0 };

function dbWith({ slime = SLIME, own = [{ id: 1 }], site = null, cells = [
  { q: 5, r: 0, terrain: 'meadow', territory_id: 9 },
  { q: 2, r: 0, terrain: 'meadow', territory_id: 8 },
  { q: 1, r: 0, terrain: 'river', territory_id: 8 }
] } = {}) {
  return {
    query: jest.fn(async (sql) => {
      if (sql.startsWith('SELECT id, house_id')) return { rows: slime ? [slime] : [] };
      if (sql.startsWith('SELECT id FROM territories')) return { rows: own };
      if (sql.includes('FROM buildings b JOIN territories')) return { rows: site ? [site] : [] };
      if (sql.includes('FROM cells c JOIN territories')) return { rows: cells };
      return { rows: [] };
    })
  };
}

describe('/admin_manor_site', () => {
  beforeEach(() => jest.clearAllMocks());

  test('нет слайма, погиб, нет своей земли, нет ничьей рядом — отказ, ничего не строит', async () => {
    expect(await placeManorSite(dbWith({ slime: null }), 5)).toEqual({ ok: false, reason: 'no_slime' });
    expect(await placeManorSite(dbWith({ slime: { ...SLIME, state: 'dead' } }), 5)).toEqual({ ok: false, reason: 'dead' });
    expect(await placeManorSite(dbWith({ own: [] }), 5)).toEqual({ ok: false, reason: 'no_realm' });
    expect(await placeManorSite(dbWith({ cells: [] }), 5)).toEqual({ ok: false, reason: 'no_land' });
    expect(land.createBuilding).not.toHaveBeenCalled();
  });

  test('новая стройка усадьбы на ближайшей проходимой клетке со всеми материалами, слайм не двигается', async () => {
    const db = dbWith();
    const r = await placeManorSite(db, 5);
    expect(r).toMatchObject({ ok: true, siteId: 77, cell: { q: 2, r: 0 }, distance: 2, created: true });
    expect(land.createBuilding).toHaveBeenCalledWith(db, expect.objectContaining({ kind: 'manor', houseId: 3, territoryId: 8 }));
    const added = Object.fromEntries(land.addSiteStock.mock.calls.map(([, id, k, n]) => (expect(id).toBe(77), [k, n])));
    expect(added).toEqual(BUILDINGS.manor.cost);
    expect(db.query.mock.calls.some(([sql]) => sql.startsWith('UPDATE slimes'))).toBe(false);
  });

  test('повтор — та же стройка, долиты только недостающие материалы', async () => {
    land.siteStock.mockResolvedValueOnce({ wood: 60, stone: 60, clay: 10 });
    const r = await placeManorSite(dbWith({ site: { id: 50, used: {}, territory_id: 9, q: 3, r: 4 } }), 5);
    expect(r).toMatchObject({ ok: true, siteId: 50, created: false, cell: { q: 3, r: 4 } });
    expect(land.createBuilding).not.toHaveBeenCalled();
    expect(land.addSiteStock.mock.calls.map(([, id, k, n]) => [id, k, n])).toEqual([[50, 'clay', 20]]);
  });
});
