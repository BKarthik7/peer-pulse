import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config.js';

export default mergeConfig(base, defineConfig({
  test: { include: ['tests/control-capacity.load.ts'], testTimeout: 300_000, hookTimeout: 60_000 },
}));
