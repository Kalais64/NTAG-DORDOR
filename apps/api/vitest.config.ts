import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Dekorator legacy (tsconfig `experimentalDecorators`, gaya NestJS) juga untuk transform test.
  oxc: { decorator: { legacy: true } },
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['**/*.int.test.ts', '**/node_modules/**', '**/dist/**'],
    allowOnly: false,
    passWithNoTests: false,
  },
});
