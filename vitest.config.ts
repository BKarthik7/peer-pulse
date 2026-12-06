import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./tests/database-setup.ts', './tests/redis-setup.ts'],
    testTimeout: 15000,
    hookTimeout: 30000,
    env: { LOG_LEVEL: 'silent' },
  },
});
