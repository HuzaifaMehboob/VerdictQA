import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AskClaudeRequest, ClaudeAnswer, ProcessRunner } from '@qa/engine';
import { describe, expect, it, vi } from 'vitest';
import type { Entry } from '../src/dataset';
import { fetchPr, PrUnavailableError, type FetchPr } from '../src/fetch-pr';
import type { ContextSource } from '@qa/review';
import { runEval } from '../src/run';

const DIFF = [
  'diff --git a/src/cart.js b/src/cart.js',
  '--- a/src/cart.js',
  '+++ b/src/cart.js',
  '@@ -10,4 +10,5 @@ export function total(items) {',
  ' const sum = items.reduce((a, i) => a + i.price, 0);',
  '-  return sum;',
  '+  const tax = sum * 0.2;',
  '+  return sum + tax;',
  ' }',
  ' ',
  '',
].join('\n');

const entry = (id: string): Entry => ({
  id,
  repo: 'acme/widgets',
  pr: 1,
  title: 'Add tax',
  description: '',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  bugs: [{ path: 'src/cart.js', start: 12, end: 12, note: 'n', source: 's' }],
});

const finding = (line: number, title: string) => ({
  path: 'src/cart.js',
  line,
  severity: 'P1',
  title,
  body: 'b',
  kind: 'logic-error',
});

/** Review: two findings; verifier: keeps the first; overview: not valid, so the fallback is used. */
function answerFor(request: AskClaudeRequest): string {
  if (request.label === 'verify') {
    return JSON.stringify({
      verdicts: [
        { index: 0, confirmed: true, reason: 'checked' },
        { index: 1, confirmed: false, reason: 'checked' },
      ],
    });
  }
  if (request.step === 'review') {
    return JSON.stringify({
      summary: 'Adds tax.',
      confidence: 3,
      findings: [finding(12, 'Tax added twice'), finding(11, 'Wrong')],
    });
  }
  return 'not json';
}

describe('runEval', () => {
  it('an entry whose fetch fails is recorded as unavailable and the run goes on', async () => {
    const fetch = vi.fn<FetchPr>(async (item) => {
      if (item.id === 'gone') throw new PrUnavailableError('404');
      return { diff: DIFF, dir: '/work/ok' };
    });
    const ask = vi.fn(async (request: AskClaudeRequest): Promise<ClaudeAnswer> => ({
      text: answerFor(request),
      model: request.model,
      durationMs: 5,
      tokens: { input: 1, output: 2, cacheRead: 3, cacheCreation: 4 },
      turns: 2,
      reads: ['src/cart.js'],
    }));
    const results = await runEval({
      entries: [entry('gone'), entry('ok')],
      flow: 'review',
      level: 'medium',
      models: { parse: 'haiku', repair: 'sonnet' },
      fetchPr: fetch,
      ask,
      workDir: '/work',
      log: () => {},
    });

    expect(results.map((r) => [r.id, r.status])).toEqual([
      ['gone', 'unavailable'],
      ['ok', 'ok'],
    ]);
    expect(ask.mock.calls[0]![0]).toMatchObject({ model: 'sonnet', cwd: '/work/ok' });
    const ok = results[1]!;
    expect(ok.findings.map((f) => [f.line, f.title, f.verified])).toEqual([
      [12, 'Tax added twice', true],
      [11, 'Wrong', false],
    ]);
    expect(ok.calls[0]).toEqual({
      label: 'review',
      tokens: { input: 1, output: 2, cacheRead: 3, cacheCreation: 4 },
      turns: 2,
      reads: ['src/cart.js'],
      ms: 5,
    });
    expect(ok.calls.map((call) => call.label)).toContain('verify');
  });
});

describe('runEval with the review-pack flow', () => {
  it('reviews with the context pack from the checkout and records its report', async () => {
    const ask = vi.fn(async (request: AskClaudeRequest): Promise<ClaudeAnswer> => ({
      text: answerFor(request),
      model: request.model,
      durationMs: 5,
      tokens: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 },
      turns: 1,
      reads: [],
    }));
    const source: ContextSource = {
      outline: async () => null,
      references: async () => [],
      tests: async () => [],
      snippet: async () => null,
    };
    const contextSource = vi.fn(() => source);
    const [result] = await runEval({
      entries: [entry('ok')],
      flow: 'review-pack',
      level: 'medium',
      models: { parse: 'haiku', repair: 'sonnet' },
      fetchPr: async () => ({ diff: DIFF, dir: '/work/ok' }),
      ask,
      workDir: '/work',
      log: () => {},
      contextSource,
    });
    expect(contextSource).toHaveBeenCalledWith({ repoDir: '/work/ok', baseSha: 'a'.repeat(40) });
    expect(result!.status).toBe('ok');
    expect(result!.context).toMatchObject({ clusters: 1, warnings: [] });
    expect(ask.mock.calls[0]![0].system).toContain('"evidence"');
  });

  it('rejects an unknown flow', async () => {
    const run = runEval({
      entries: [],
      flow: 'nope',
      level: 'low',
      models: { parse: 'h', repair: 's' },
      fetchPr: async () => ({ diff: '', dir: '' }),
      ask: vi.fn(),
      workDir: '/w',
      log: () => {},
    });
    await expect(run).rejects.toThrow('Known: review, review-pack');
  });
});

describe('fetchPr', () => {
  it('throws PrUnavailableError when GitHub answers 404', async () => {
    const run = vi.fn<ProcessRunner>(async () => ({
      code: 1,
      stdout: '',
      stderr: 'gh: Not Found (HTTP 404)',
    }));
    const workDir = path.join(tmpdir(), 'qa-eval-test');
    await expect(fetchPr(entry('gone'), workDir, run)).rejects.toBeInstanceOf(PrUnavailableError);
    expect(run.mock.calls[0]![0]).toBe('gh');
  });
});
