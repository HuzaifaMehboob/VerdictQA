import { defineConfig, devices } from '@playwright/test';

/**
 * Runs the generated tests in tests/qa.
 *
 * The app under test comes from the command line:
 *   BASE_URL=https://your-preview.vercel.app npx playwright test          (bash)
 *   $env:BASE_URL="https://your-preview.vercel.app"; npx playwright test   (PowerShell)
 *
 * Without BASE_URL, the local demo app (apps/demo) is started on port 5173.
 */
const baseURL = process.env.BASE_URL ?? 'http://localhost:5173';

export default defineConfig({
  testDir: './tests/qa',
  outputDir: './test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: 'node apps/demo/serve.js',
        url: baseURL,
        reuseExistingServer: !process.env.CI,
      },
});
