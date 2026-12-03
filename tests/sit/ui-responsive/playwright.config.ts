/**
 * Suite responsif prototipe (index.html + pos.html) — milik qa-security-engineer.
 *
 * Variabel lingkungan:
 *   PROTO_ROOT   folder berisi server.cjs/server.js yang diuji (default: root repo ini). Untuk menguji branch lain,
 *                arahkan ke worktree branch tersebut, mis. PROTO_ROOT=/path/worktree-fix-ui.
 *   BASE_URL     pakai server yang sudah berjalan (webServer tidak dinyalakan). Default http://127.0.0.1:8765.
 *   UI_PORT      port server prototipe yang dinyalakan suite (default 8765; ganti bila port sedang dipakai).
 *   UI_OUT       folder keluaran screenshot + temuan JSON (default: ./.artifacts di folder ini).
 */
import { defineConfig, devices } from '@playwright/test';
import type { Project } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { outDir, VIEWPORTS } from './env.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const protoRoot = path.resolve(process.env.PROTO_ROOT ?? path.join(here, '..', '..', '..'));
const externalBase = process.env.BASE_URL;
const port = process.env.UI_PORT ?? '8765';
const baseURL = externalBase ?? `http://127.0.0.1:${port}`;

function project(kind: 'android' | 'ios', w: number, h: number): Project {
  const phone = w <= 480;
  const base =
    kind === 'android'
      ? phone
        ? devices['Pixel 7']
        : devices['Galaxy Tab S4']
      : phone
        ? devices['iPhone 15']
        : devices['iPad Mini'];
  return {
    name: `${kind}-${String(w)}x${String(h)}`,
    use: {
      ...base,
      browserName: kind === 'android' ? 'chromium' : 'webkit',
      viewport: { width: w, height: h },
      screen: { width: w, height: h },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    },
    metadata: { kind, w, h },
  };
}

export default defineConfig({
  testDir: here,
  testMatch: /.*\.spec\.ts$/,
  outputDir: path.join(outDir, 'pw-output'),
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  timeout: 60_000,
  reporter: [['list'], ['json', { outputFile: path.join(outDir, 'results.json') }]],
  use: {
    baseURL,
    locale: 'id-ID',
    timezoneId: 'Asia/Jakarta',
    trace: 'off',
  },
  projects: VIEWPORTS.flatMap(([w, h]) => [project('android', w, h), project('ios', w, h)]),
  ...(externalBase
    ? {}
    : {
        webServer: {
          // server.cjs/server.js dijalankan lewat launcher CJS (root package.json bisa "type": "module").
          command: `"${process.execPath}" "${path.join(here, 'serve-prototype.ts')}" "${protoRoot}"`,
          cwd: protoRoot,
          url: `${baseURL}/api/health`,
          env: { PORT: port, HOST: '127.0.0.1' },
          reuseExistingServer: process.env.UI_REUSE_SERVER === '1',
          timeout: 30_000,
          stdout: 'ignore' as const,
          stderr: 'pipe' as const,
        },
      }),
});
