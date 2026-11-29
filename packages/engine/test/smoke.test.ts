import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatSmoke } from '../src/format';
import { runSmoke, type SmokeBrowser, type SmokePage } from '../src/smoke';

/** A fake page for one URL: its status, console errors and page errors. */
function fakeBrowser(
  pages: Record<
    string,
    { status?: number; console?: string[]; pageErrors?: string[]; throws?: string }
  >,
) {
  const calls: string[] = [];
  const browser: SmokeBrowser = {
    async newPage() {
      const listeners: Record<string, (arg: never) => void> = {};
      const page: SmokePage = {
        on: (event: string, listener: (arg: never) => void) => {
          listeners[event] = listener;
        },
        async goto(url) {
          calls.push(`goto ${url}`);
          const spec = pages[new URL(url).pathname]!;
          if (spec.throws) throw new Error(spec.throws);
          for (const text of spec.console ?? [])
            listeners.console!({ type: () => 'error', text: () => text } as never);
          for (const message of spec.pageErrors ?? [])
            listeners.pageerror!(new Error(message) as never);
          return spec.status === undefined ? null : { status: () => spec.status! };
        },
        async waitForLoadState() {},
        async screenshot({ path: file }) {
          calls.push(`screenshot ${path.basename(file)}`);
          const { writeFileSync } = await import('node:fs');
          writeFileSync(file, 'png');
        },
        async close() {},
      } as SmokePage;
      return page;
    },
    close: vi.fn(async () => {}),
  };
  return { browser, calls };
}

describe('runSmoke', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'qa-smoke-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('only opens and screenshots each page, and passes pages that load cleanly', async () => {
    const { browser, calls } = fakeBrowser({ '/': { status: 200 }, '/items': { status: 200 } });
    const launch = vi.fn(async () => browser);
    const run = await runSmoke({
      baseUrl: 'https://verdictqa.vercel.app',
      pages: ['/', '/items'],
      root,
      runsDir: path.join(root, 'runs'),
      headers: { 'x-vercel-protection-bypass': 's' },
      launch,
    });

    expect(launch).toHaveBeenCalledWith({ 'x-vercel-protection-bypass': 's' });
    // goto and screenshot only: smoke mode never clicks, types or submits.
    expect(calls).toEqual([
      'goto https://verdictqa.vercel.app/',
      'screenshot 1-home.png',
      'goto https://verdictqa.vercel.app/items',
      'screenshot 2-items.png',
    ]);
    expect(run).toMatchObject({ passed: 2, failed: 0 });
    expect(run.pages[0]).toMatchObject({ path: '/', status: 200, ok: true, problems: [] });
    expect(existsSync(path.join(root, run.pages[0]!.screenshot!))).toBe(true);
    expect(JSON.parse(readFileSync(path.join(root, run.resultsFile), 'utf8')).passed).toBe(2);
    expect(browser.close).toHaveBeenCalledOnce();
  });

  it('fails pages with an error status, console or page errors, or no load', async () => {
    const { browser } = fakeBrowser({
      '/missing': { status: 404 },
      '/noisy': { status: 200, console: ['TypeError: x is undefined'], pageErrors: ['boom'] },
      '/down': { throws: 'net::ERR_CONNECTION_REFUSED at https://x' },
    });
    const run = await runSmoke({
      baseUrl: 'https://verdictqa.vercel.app',
      pages: ['/missing', '/noisy', '/down'],
      root,
      runsDir: path.join(root, 'runs'),
      launch: async () => browser,
    });

    expect(run).toMatchObject({ passed: 0, failed: 3 });
    expect(run.pages.map((p) => p.problems)).toEqual([
      ['HTTP 404'],
      ['console error: TypeError: x is undefined', 'page error: boom'],
      ['could not load: net::ERR_CONNECTION_REFUSED at https://x'],
    ]);
    const text = formatSmoke(run);
    expect(text).toContain('✗ /missing  HTTP 404');
    expect(text).toContain('         console error: TypeError: x is undefined');
    expect(text).toContain('3 pages · 0 passed · 3 failed');
  });
});
