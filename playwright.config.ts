import { existsSync } from 'node:fs';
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
 *
 * Vercel previews behind Deployment Protection: put a "Protection Bypass for
 * Automation" secret in .env as VERCEL_AUTOMATION_BYPASS_SECRET and every
 * request carries it (the engine sends the same headers, see vercel.ts).
 */
if (existsSync('.env')) process.loadEnvFile('.env');

const LOCAL_DEMO = 'http://localhost:5173';
const baseURL = process.env.BASE_URL ?? LOCAL_DEMO;
const bypassSecret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();

export default defineConfig({
  // `qa run` sets QA_TESTS_DIR to the folder of the specs it runs.
  testDir: process.env.QA_TESTS_DIR ?? './tests/qa',
  outputDir: './test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL,
    screenshot: 'on',
    // A trace records every request header, the bypass secret included, so
    // none is kept when the secret is sent.
    trace: bypassSecret ? 'off' : 'retain-on-failure',
    extraHTTPHeaders: bypassSecret
      ? { 'x-vercel-protection-bypass': bypassSecret, 'x-vercel-set-bypass-cookie': 'true' }
      : undefined,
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
