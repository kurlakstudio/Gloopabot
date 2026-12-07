module.exports = {
  testEnvironment: 'node',
  testMatch: ['**/tests/**/*.test.js'],
  testPathIgnorePatterns: ['/node_modules/'],
  collectCoverageFrom: ['src/**/*.js'],
  coverageDirectory: 'coverage',
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@tests/(.*)$': '<rootDir>/tests/$1'
  },
  setupFilesAfterEnv: ['<rootDir>/tests/setup.js'],
  testTimeout: 20000,
  // Интеграционные наборы делят одну тестовую БД (DATABASE_URL_TEST) — только последовательно.
  maxWorkers: process.env.DATABASE_URL_TEST ? 1 : '50%',
  clearMocks: true,
  restoreMocks: true,
  verbose: true
};
