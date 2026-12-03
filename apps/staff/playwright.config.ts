import { defineConfig, devices } from '@playwright/test';

// Smoke E1 di dua profil tablet (portrait). Default memakai MSW lewat dev server Vite;
// E2E_BASE_URL menunjuk ke deployment lain (mis. API nyata) tanpa menyalakan dev server.
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const tablet = {
  hasTouch: true,
  deviceScaleFactor: 2,
  locale: 'id-ID',
  timezoneId: 'Asia/Jakarta',
};

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  forbidOnly: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    {
      name: 'android-tablet-chrome',
      use: { ...devices['Galaxy Tab S4'], ...tablet, viewport: { width: 800, height: 1280 } },
    },
    {
      name: 'ipad-safari',
      use: { ...devices['iPad (gen 7)'], ...tablet, viewport: { width: 820, height: 1180 } },
    },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: 'pnpm exec vite --port 5173 --strictPort',
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 60_000,
      },
});
