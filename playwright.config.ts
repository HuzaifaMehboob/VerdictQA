import { defineConfig, devices } from '@playwright/test';

/**
 * Runs the generated tests in tests/qa.
 *
 * The app under test comes from the command line:
 *   BASE_URL=https://your-preview.vercel.app npx playwright test          (bash)
 *   $env:BASE_URL="https://your-preview.vercel.app"; npx playwright test   (PowerShell)
 *
 * When it is the local demo app (the default), that app is started on port 5173.
 * `qa run` uses this same config and puts its output in runs/<runId>/.
 */
const LOCAL_DEMO = 'http://localhost:5173';
const baseURL = process.env.BASE_URL ?? LOCAL_DEMO;

export default defineConfig({
  testDir: './tests/qa',
  outputDir: './test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL,
    screenshot: 'on',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer:
    baseURL === LOCAL_DEMO
      ? {
          command: 'node apps/demo/serve.js',
          url: LOCAL_DEMO,
          reuseExistingServer: !process.env.CI,
        }
      : undefined,
});
