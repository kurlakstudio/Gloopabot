const { storageButtonKey } = require('../../src/services/houseService');

describe('storageButtonKey: подпись кнопки склада по виду постройки', () => {
  test('шалаш, усадьба, склад рода', () => {
    expect(storageButtonKey({ kind: 'hut' })).toBe('house.btn_hut_storage');
    expect(storageButtonKey({ kind: 'manor' })).toBe('house.btn_manor_storage');
    expect(storageButtonKey({ kind: 'storage' })).toBe('house.btn_storage');
  });
});
