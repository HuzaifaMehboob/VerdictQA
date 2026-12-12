import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessRunner } from '../src/process';
import { runPaths, runPlaywright } from '../src/runner';

describe('runPlaywright', () => {
  let root: string;
  const secret = 'bypass-secret-value-123';
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'qa-runner-'));
    vi.stubEnv('VERCEL_AUTOMATION_BYPASS_SECRET', secret);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it('masks secrets that Playwright copied into the report, on disk and in the result', async () => {
    const runDir = runPaths(path.join(root, 'runs'), 'r1');
    // Playwright puts the config, extraHTTPHeaders included, into the JSON report.
    const run = vi.fn<ProcessRunner>(async () => {
      writeFileSync(
        runDir.report,
        JSON.stringify({
          config: { use: { extraHTTPHeaders: { 'x-vercel-protection-bypass': secret } } },
          suites: [],
        }),
      );
      return { code: 0, stdout: '', stderr: '' };
    });

    const report = (await runPlaywright({
      files: [path.join(root, 'tests', 'PD-1.spec.ts')],
      baseUrl: 'https://preview.vercel.app',
      root,
      runDir,
      run,
    })) as { config: { use: { extraHTTPHeaders: Record<string, string> } } };

    expect(report.config.use.extraHTTPHeaders['x-vercel-protection-bypass']).toBe('[secret]');
    expect(readFileSync(runDir.report, 'utf8')).not.toContain(secret);
    const [, args, options] = run.mock.calls[0]!;
    expect(args).toContain(String.raw`PD-1\.spec\.ts`);
    expect(options.env?.QA_TESTS_DIR).toBe(path.join(root, 'tests'));
  });

  it("gives the generated tests the preview and its bypass secret, not the app's other secrets", async () => {
    vi.stubEnv('GITHUB_WEBHOOK_SECRET', 'webhook-secret');
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'claude-login');
    vi.stubEnv('PLAYWRIGHT_BROWSERS_PATH', '/ms-playwright');
    const runDir = runPaths(path.join(root, 'runs'), 'r2');
    const run = vi.fn<ProcessRunner>(async () => {
      writeFileSync(runDir.report, '{}');
      return { code: 0, stdout: '', stderr: '' };
    });
    await runPlaywright({
      files: [path.join(root, 'tests', 'PD-1.spec.ts')],
      baseUrl: 'https://preview.vercel.app',
      root,
      runDir,
      run,
    });
    const [, , options] = run.mock.calls[0]!;
    expect(options.env).toMatchObject({
      BASE_URL: 'https://preview.vercel.app',
      VERCEL_AUTOMATION_BYPASS_SECRET: secret,
      PLAYWRIGHT_BROWSERS_PATH: '/ms-playwright',
    });
    expect(options.env).not.toHaveProperty('GITHUB_WEBHOOK_SECRET');
    expect(options.env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
  });
});
