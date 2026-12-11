process.env.NODE_ENV = 'test';

// Новый слайм и воскрешение — в случайной клетке стартовой зоны (GDD §15.4). Старые тесты
// рассчитаны на центр зоны: спавн в тестах детерминирован (и в beforeAll), настоящая
// функция — world.getRandomSpawnCell.real.
const world = require('../src/repositories/world');
if (!world.getRandomSpawnCell.real) {
  const real = world.getRandomSpawnCell;
  world.getRandomSpawnCell = (db) => world.getSpawnCell(db);
  world.getRandomSpawnCell.real = real;
}
