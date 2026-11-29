import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { newRunId, runPaths } from './runner';

/**
 * Smoke mode (QA-19): the only kind of run allowed on production. It opens
 * each listed page, checks it loads (HTTP status below 400) without console
 * or page errors, and takes a screenshot. It never clicks, types or submits:
 * the only browser actions used are goto, wait and screenshot.
 */

export interface SmokePageResult {
  path: string;
  url: string;
  status?: number;
  ok: boolean;
  /** Why the page failed: HTTP status, console errors, page errors, navigation errors. */
  problems: string[];
  /** Relative to the repo root. */
  screenshot?: string;
  durationMs: number;
}

export interface SmokeRun {
  runId: string;
  startedAt: string;
  baseUrl: string;
  pages: SmokePageResult[];
  passed: number;
  failed: number;
  /** The run folder and its results file, relative to the repo root. */
  dir: string;
  resultsFile: string;
}

/** The parts of a Playwright page that smoke mode uses: no click, fill or press. */
export interface SmokePage {
  on(event: 'console', listener: (message: { type(): string; text(): string }) => void): unknown;
  on(event: 'pageerror', listener: (error: Error) => void): unknown;
  goto(
    url: string,
    options: { waitUntil: 'load'; timeout: number },
  ): Promise<{ status(): number } | null>;
  waitForLoadState(state: 'networkidle', options: { timeout: number }): Promise<void>;
  screenshot(options: { path: string; fullPage: boolean }): Promise<unknown>;
  close(): Promise<void>;
}

export interface SmokeBrowser {
  newPage(): Promise<SmokePage>;
  close(): Promise<void>;
}

export interface RunSmokeOptions {
  baseUrl: string;
  /** Paths to open, e.g. ['/', '/items']. */
  pages: string[];
  /** Repo root; paths in the results are relative to it. */
  root: string;
  /** Parent folder of run folders, e.g. `<root>/runs`. */
  runsDir: string;
  /** Sent with every request (the Vercel protection bypass). */
  headers?: Record<string, string>;
  /** Injected for tests. Defaults to headless Chromium. */
  launch?: (headers: Record<string, string>) => Promise<SmokeBrowser>;
  timeoutMs?: number;
}

async function launchChromium(headers: Record<string, string>): Promise<SmokeBrowser> {
  const browser = await chromium.launch();
  const context = await browser.newContext({ extraHTTPHeaders: headers });
  return {
    newPage: () => context.newPage() as Promise<SmokePage>,
    close: () => browser.close(),
  };
}

const slug = (pagePath: string) =>
  pagePath.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'home';

export async function runSmoke(options: RunSmokeOptions): Promise<SmokeRun> {
  const { root, timeoutMs = 30_000 } = options;
  const runId = newRunId();
  const paths = runPaths(options.runsDir, runId);
  const relative = (file: string) => path.relative(root, file).split(path.sep).join('/');
  await mkdir(paths.artifacts, { recursive: true });

  const startedAt = new Date().toISOString();
  const browser = await (options.launch ?? launchChromium)(options.headers ?? {});
  const results: SmokePageResult[] = [];
  try {
    for (const [index, pagePath] of options.pages.entries()) {
      const url = new URL(pagePath, options.baseUrl).href;
      const page = await browser.newPage();
      const problems: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error') problems.push(`console error: ${message.text()}`);
      });
      page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));

      const started = Date.now();
      let status: number | undefined;
      try {
        const response = await page.goto(url, { waitUntil: 'load', timeout: timeoutMs });
        status = response?.status();
        if (status === undefined) problems.push('no response');
        else if (status >= 400) problems.push(`HTTP ${status}`);
        await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
      } catch (error) {
        problems.push(
          `could not load: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
        );
      }

      const screenshot = path.join(paths.artifacts, `${index + 1}-${slug(pagePath)}.png`);
      const shot = await page
        .screenshot({ path: screenshot, fullPage: true })
        .then(() => relative(screenshot))
        .catch(() => undefined);
      await page.close();

      results.push({
        path: pagePath,
        url,
        ...(status !== undefined && { status }),
        ok: problems.length === 0,
        problems,
        ...(shot && { screenshot: shot }),
        durationMs: Date.now() - started,
      });
    }
  } finally {
    await browser.close();
  }

  const run: SmokeRun = {
    runId,
    startedAt,
    baseUrl: options.baseUrl,
    pages: results,
    passed: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    dir: relative(paths.dir),
    resultsFile: relative(paths.results),
  };
  await writeFile(paths.results, `${JSON.stringify(run, null, 2)}\n`, 'utf8');
  return run;
}
