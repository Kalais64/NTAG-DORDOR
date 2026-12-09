import { defineConfig, devices } from '@playwright/test';

// Smoke E1 di dua tablet, landscape (AC5 CORE_POS-003) dan portrait. Default memakai MSW lewat dev server Vite (:5173).
// E2E_API=1 → hanya `e2e/real-api/` terhadap API nyata: dev server terpisah (:5174, VITE_API_MOCK=0) agar
// tidak memakai ulang server MSW, satu worker (DB bersama). E2E_BASE_URL = deployment lain tanpa dev server.
const realApi = process.env.E2E_API === '1';
const port = realApi ? 5174 : 5173;
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${String(port)}`;
const tablet = {
  hasTouch: true,
  deviceScaleFactor: 2,
  locale: 'id-ID',
  timezoneId: 'Asia/Jakarta',
};

export default defineConfig({
  testDir: 'e2e',
  ...(realApi && { testMatch: 'real-api/**/*.spec.ts', workers: 1 }),
  outputDir: 'test-results',
  forbidOnly: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    {
      name: 'android-tablet-landscape',
      use: { ...devices['Galaxy Tab S4 landscape'], ...tablet },
    },
    {
      name: 'ipad-landscape',
      use: { ...devices['iPad (gen 7) landscape'], ...tablet },
    },
    {
      name: 'android-tablet-chrome',
      use: { ...devices['Galaxy Tab S4'], ...tablet, viewport: { width: 800, height: 1280 } },
    },
    {
      name: 'ipad-safari',
      use: { ...devices['iPad (gen 7)'], ...tablet, viewport: { width: 820, height: 1180 } },
    },
    // Backoffice dipakai Owner juga dari HP (CORE_IAM-005 AC5); POS tidak ditargetkan untuk HP.
    ...(realApi
      ? []
      : [
          {
            name: 'android-phone',
            testMatch: 'bo-*.spec.ts',
            use: { ...devices['Pixel 7'], locale: 'id-ID', timezoneId: 'Asia/Jakarta' },
          },
        ]),
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `pnpm exec vite --port ${String(port)} --strictPort`,
        env: realApi ? { VITE_API_MOCK: '0' } : {},
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 60_000,
      },
});
