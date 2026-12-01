import { defineConfig, mergeConfig } from 'vitest/config';

import viteConfig from './vite.config.js';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
      exclude: ['**/*.int.test.ts', '**/node_modules/**', '**/dist/**'],
      allowOnly: false,
      passWithNoTests: false,
    },
  }),
);
