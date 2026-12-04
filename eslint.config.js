// @ts-check
// Konfigurasi ESLint bersama (flat config). Setiap package menjalankan `eslint .`;
// ESLint 10 mencari config ini naik dari direktori file yang di-lint.
import js from '@eslint/js';
import vitest from '@vitest/eslint-plugin';
import prettier from 'eslint-config-prettier/flat';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores([
    '**/dist/**',
    '**/coverage/**',
    '**/.turbo/**',
    '**/node_modules/**',
    // Prototipe lama: referensi UX saja, tidak di-lint.
    'app.js',
    'menu-data.js',
    'pos-bridge.js',
    'pos.js',
    'server.cjs',
    'assets/**',
  ]),

  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: {
        projectService: true,
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
    rules: {
      // Uang wajib bigint/Rupiah; cegah aritmetika campur aduk & promise yang terlupa.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-import-type-side-effects': 'error',
      'no-console': 'error',
    },
  },

  // NestJS (apps/api saja): class @Module()/@Controller() boleh tanpa member. Di luar API aturan
  // strict tetap penuh (class kosong tanpa decorator tetap error). Keputusan supervisor.
  {
    files: ['apps/api/**/*.ts'],
    rules: {
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
    },
  },

  // Test: larang .only / .skip agar test tidak bisa "dilewati" diam-diam.
  {
    files: ['**/*.test.ts', '**/*.test.tsx', '**/*.spec.ts', '**/*.spec.tsx'],
    plugins: { vitest },
    rules: {
      ...vitest.configs.recommended.rules,
      'vitest/no-focused-tests': ['error', { fixable: false }],
      'vitest/no-disabled-tests': 'error',
      'vitest/expect-expect': 'error',
    },
  },

  // Domain pajak murni (CORE_POS-001): deterministik, uang hanya bigint (Rupiah).
  // Tanpa jam/locale, tanpa parsing float, tanpa pembulatan Math.* dan literal desimal.
  {
    files: ['packages/contracts/src/pos/pricing/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'Date', message: 'Pricing harus murni; waktu diteruskan sebagai input.' },
        { name: 'Intl', message: 'Pricing tidak bergantung locale; format di lapisan UI.' },
        { name: 'parseFloat', message: 'Uang tidak pernah float; pakai bigint/Rupiah.' },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'Number', property: 'parseFloat', message: 'Uang tidak pernah float.' },
        ...['round', 'floor', 'ceil', 'trunc'].map((property) => ({
          object: 'Math',
          property,
          message: 'Jangan membulatkan uang dengan float; pakai helper bigint di arith.ts.',
        })),
      ],
      'no-restricted-syntax': [
        'error',
        {
          // Hanya literal angka (raw diawali digit atau titik): 0.11, .5, 1., 1e-2. String tidak kena.
          selector:
            'Literal[raw=/^(\\d[\\d_]*)?\\.\\d|^\\d[\\d_]*\\.$|^\\d[\\d_]*(\\.\\d*)?[eE]-/]',
          message: 'Literal desimal dilarang di pricing; nyatakan tarif dalam basis poin (bigint).',
        },
      ],
    },
  },

  // File JS biasa (config) tidak di-typecheck.
  {
    files: ['**/*.js', '**/*.cjs', '**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
  },

  prettier,
);
