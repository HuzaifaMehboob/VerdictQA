import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ask } from '../src/claude';
import { readErrorDetails, triageFailures, type TriageOptions } from '../src/repair';
import type { CriterionResult } from '../src/results';
import type { RunPlaywrightOptions } from '../src/runner';
import { extractTestSource, replaceTestSource } from '../src/spec';
import { triagePrompt } from '../src/triage';
import { UsageLimitError } from '../src/usage';

const SPEC = `import { test, expect } from '@playwright/test';

test.describe('PD-2: Delete item', () => {
  test('[PD-2#AC1] Delete opens a dialog', async ({ page }, testInfo) => {
    await page.goto('/');
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  test('[PD-2#AC4] Confirming removes the item', async ({ page }, testInfo) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Remove' })).toBeVisible();
  });

  test.fixme('[PD-2#AC5] It should feel fast', async () => {});
});
`;

const ref = { ticketKey: 'PD-2', criterionId: 'AC4' };

const FIXED = `test('Confirming removes the item', async ({ page }, testInfo) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Delete' })).toBeVisible();
});`;

const failure: CriterionResult = {
  ticketKey: 'PD-2',
  criterionId: 'AC4',
  title: 'Confirming removes the item',
  status: 'fail',
  durationMs: 5000,
  error: 'expect(locator).toBeVisible() failed',
  screenshots: [],
};

/** A Playwright stand-in whose rerun of AC4 passes or fails. */
const rerun = (status: 'expected' | 'unexpected') =>
  vi.fn(async (_options: RunPlaywrightOptions) => ({
    suites: [
      {
        specs: [
          {
            title: '[PD-2#AC4] Confirming removes the item',
            tests: [{ status, results: [{ duration: 900 }] }],
          },
        ],
      },
    ],
  }));

describe('test source helpers', () => {
  it('extracts one test by its tag, without indentation', () => {
    const source = extractTestSource(SPEC, ref)!;
    expect(source.split('\n')[0]).toBe(
      "test('[PD-2#AC4] Confirming removes the item', async ({ page }, testInfo) => {",
    );
    expect(source.split('\n').at(-1)).toBe('});');
    expect(extractTestSource(SPEC, { ticketKey: 'PD-2', criterionId: 'AC5' })).toBe(
      "test.fixme('[PD-2#AC5] It should feel fast', async () => {});",
    );
    expect(extractTestSource(SPEC, { ticketKey: 'PD-2', criterionId: 'AC9' })).toBeUndefined();
  });

  it('replaces one test and leaves the others', async () => {
    const tagged = FIXED.replace("'Confirming", "'[PD-2#AC4] Confirming");
    const updated = await replaceTestSource(SPEC, ref, tagged, 'PD-2.spec.ts');
    expect(updated).toContain("{ name: 'Delete' }");
    expect(updated).not.toContain("{ name: 'Remove' }");
    expect(updated).toContain('[PD-2#AC1] Delete opens a dialog');
    expect(updated).toContain('[PD-2#AC5] It should feel fast');
  });
});

describe('readErrorDetails', () => {
  it('keeps only the "Error details" section of error-context.md', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'qa-ctx-'));
    try {
      const file = path.join(dir, 'error-context.md');
      writeFileSync(
        file,
        '# Instructions\n\n- Explain why\n\n# Error details\n\n```\nError: toBeHidden failed\n```\n\n# Test source\n\n```ts\ncode\n```\n',
      );
      expect(await readErrorDetails(file)).toBe('```\nError: toBeHidden failed\n```');
      expect(await readErrorDetails(path.join(dir, 'missing.md'))).toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('triagePrompt', () => {
  it('includes the criterion, test, failure and mentions the screenshot', () => {
    const prompt = triagePrompt({
      ticket: { key: 'PD-2', title: 'Delete item' },
      criterion: { id: 'AC4', text: 'Confirming removes the item' },
      baseUrl: 'https://preview.vercel.app',
      testCode: 'test(...)',
      errorDetails: 'Error: toBeHidden failed',
      screenshot: '/tmp/shot.png',
    });
    expect(prompt).toContain('Criterion AC4: Confirming removes the item');
    expect(prompt).toContain('Error: toBeHidden failed');
    expect(prompt).toContain('The attached image is the screenshot');
    expect(prompt).toContain('Judge by the criterion, not by the test');
    expect(prompt).toContain('Never weaken the test');
  });
});

describe('triageFailures', () => {
  let root: string;
  let spec: string;
  let options: TriageOptions;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'qa-repair-'));
    const testsDir = path.join(root, 'tests', 'qa');
    mkdirSync(testsDir, { recursive: true });
    spec = path.join(testsDir, 'PD-2.spec.ts');
    writeFileSync(spec, SPEC);
    options = {
      ask: vi.fn<Ask>(),
      model: 'sonnet',
      baseUrl: 'http://localhost:5173',
      root,
      testsDir,
      runDir: path.join(root, 'runs', 'r1'),
      runPlaywright: rerun('expected'),
    };
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const answer = (json: object) => vi.fn<Ask>(async () => JSON.stringify(json));

  it('records a real bug without touching the test', async () => {
    const ask = answer({ verdict: 'real_bug', reason: 'The item is still listed.' });
    const {
      results: [result],
    } = await triageFailures([failure], { ...options, ask });

    expect(result!.triage).toEqual({ verdict: 'real_bug', reason: 'The item is still listed.' });
    expect(result!.status).toBe('fail');
    expect(options.runPlaywright).not.toHaveBeenCalled();
    expect(readFileSync(spec, 'utf8')).toBe(SPEC);

    const request = ask.mock.calls[0]![0];
    expect(request).toMatchObject({ model: 'sonnet', step: 'repair', label: 'repair PD-2 AC4' });
    expect(request.prompt).toContain("{ name: 'Remove' }"); // the failing test's source
  });

  it('repairs a broken test once: saves the fix when the rerun passes', async () => {
    const ask = answer({ verdict: 'broken_test', reason: 'Wrong button name.', fixedTest: FIXED });
    const {
      results: [result],
    } = await triageFailures([failure], { ...options, ask });

    expect(result).toMatchObject({
      status: 'pass',
      triage: { verdict: 'broken_test', reason: 'Wrong button name.', repaired: true },
    });
    const saved = readFileSync(spec, 'utf8');
    expect(saved).toContain("test('[PD-2#AC4] Confirming removes the item'");
    expect(saved).toContain("{ name: 'Delete' }");

    const [call] = vi.mocked(options.runPlaywright!).mock.calls[0]!;
    expect(call.titleFilter).toBe('[PD-2#AC4]');
    expect(call.runDir.dir).toBe(path.join(root, 'runs', 'r1', 'repairs', 'PD-2-AC4'));
    expect(ask).toHaveBeenCalledOnce();
  });

  it('puts the original back and reports "could not be repaired" when the rerun still fails', async () => {
    const ask = answer({ verdict: 'broken_test', reason: 'Wrong button name.', fixedTest: FIXED });
    const {
      results: [result],
    } = await triageFailures([failure], {
      ...options,
      ask,
      runPlaywright: rerun('unexpected'),
    });

    expect(result).toMatchObject({
      status: 'fail',
      triage: { verdict: 'broken_test', repaired: false },
    });
    expect(readFileSync(spec, 'utf8')).toBe(SPEC);
  });

  it('reuses the verdict for the same failure on a re-run, with no model call', async () => {
    const ask = answer({ verdict: 'real_bug', reason: 'The item is still listed.' });
    await triageFailures([{ ...failure, error: `${failure.error} after 4980ms` }], {
      ...options,
      ask,
    });
    // Same test and error; only a timing differs.
    const {
      results: [result],
    } = await triageFailures([{ ...failure, error: `${failure.error} after 5012ms` }], {
      ...options,
      ask,
    });

    expect(result!.triage).toEqual({ verdict: 'real_bug', reason: 'The item is still listed.' });
    expect(ask).toHaveBeenCalledOnce();
    expect(existsSync(path.join(root, 'tests', 'qa', 'PD-2.triage.json'))).toBe(true);
  });

  it('keeps the cache in triageCacheDir when every run gets a new spec folder (the worker)', async () => {
    const ask = answer({ verdict: 'real_bug', reason: 'Still listed.' });
    const cacheDir = path.join(root, 'data', 'triage', 'acme', 'shop');
    const freshRun = (n: number) => {
      const testsDir = path.join(root, 'runs', 'jobs', String(n), 'tests', 'qa');
      mkdirSync(testsDir, { recursive: true });
      writeFileSync(path.join(testsDir, 'PD-2.spec.ts'), SPEC);
      return { ...options, ask, testsDir, triageCacheDir: cacheDir };
    };
    await triageFailures([failure], freshRun(1));
    await triageFailures([failure], freshRun(2));
    expect(ask).toHaveBeenCalledOnce();
    expect(existsSync(path.join(cacheDir, 'PD-2.triage.json'))).toBe(true);
  });

  it('triages again when the test or the error changes', async () => {
    const ask = answer({ verdict: 'real_bug', reason: 'Still listed.' });
    await triageFailures([failure], { ...options, ask });
    await triageFailures([{ ...failure, error: 'Timed out waiting for dialog' }], {
      ...options,
      ask,
    });
    writeFileSync(spec, SPEC.replace("{ name: 'Remove' }", "{ name: 'Erase' }"));
    await triageFailures([failure], { ...options, ask });
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('does not repeat a failed repair for the same failure', async () => {
    const ask = answer({ verdict: 'broken_test', reason: 'Wrong button name.', fixedTest: FIXED });
    const failing = { ...options, ask, runPlaywright: rerun('unexpected') };
    await triageFailures([failure], failing);
    const {
      results: [result],
    } = await triageFailures([failure], failing);

    expect(result!.triage).toEqual({
      verdict: 'broken_test',
      reason: 'Wrong button name.',
      repaired: false,
    });
    expect(ask).toHaveBeenCalledOnce();
    expect(failing.runPlaywright).toHaveBeenCalledOnce();
  });

  it('records "unknown" when the model never gives a usable answer', async () => {
    const ask = vi.fn<Ask>(async () => 'I am not sure.');
    const {
      results: [result],
    } = await triageFailures([failure], { ...options, ask });
    expect(result!.triage).toMatchObject({ verdict: 'unknown' });
    expect(result!.triage!.reason).toMatch(/Could not triage PD-2 AC4 after one retry/);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('asks again when the fixed test is unusable', async () => {
    const ask = vi
      .fn<Ask>()
      .mockResolvedValueOnce(
        JSON.stringify({ verdict: 'broken_test', reason: 'r', fixedTest: 'no code here' }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({ verdict: 'broken_test', reason: 'r', fixedTest: FIXED }),
      );
    const {
      results: [result],
    } = await triageFailures([failure], { ...options, ask });
    expect(result!.triage).toMatchObject({ repaired: true });
    expect(ask.mock.calls[1]![0].prompt).toMatch(/fixedTest is not usable/);
  });

  it('keeps finished verdicts and stops calling when the usage cap is reached', async () => {
    const second = { ...failure, criterionId: 'AC1', title: 'Delete opens a dialog' };
    const ask = vi
      .fn<Ask>()
      .mockResolvedValueOnce(JSON.stringify({ verdict: 'real_bug', reason: 'Still listed.' }))
      .mockRejectedValueOnce(new UsageLimitError('Usage cap reached: 1 of 1'));
    const { results, stoppedBy } = await triageFailures([failure, second], { ...options, ask });

    expect(results[0]!.triage).toEqual({ verdict: 'real_bug', reason: 'Still listed.' });
    expect(results[1]!.triage).toEqual({
      verdict: 'unknown',
      reason: 'usage cap reached',
    });
    expect(stoppedBy).toBe('Usage cap reached: 1 of 1');
  });

  it('leaves passing, skipped and untagged results alone', async () => {
    const passing = { ...failure, status: 'pass' as const };
    const untagged = { ...failure, ticketKey: undefined, criterionId: undefined };
    const { results, stoppedBy } = await triageFailures([passing, untagged], options);
    expect(results).toEqual([passing, untagged]);
    expect(stoppedBy).toBeUndefined();
    expect(options.ask).not.toHaveBeenCalled();
  });
});
