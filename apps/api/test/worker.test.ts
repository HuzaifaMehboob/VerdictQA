import path from 'node:path';
import type { RunTicketsOptions, TestRun } from '@qa/engine';
import { parseConfig, type LoadedConfig } from '@qa/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMENT_MARKER, type GitHubPort } from '../src/github/github-app';
import { JobStore, MAX_ATTEMPTS } from '../src/jobs/job-store';
import { runComment } from '../src/worker/comment';
import { workOnce, type WorkerDeps } from '../src/worker/process-job';

const root = path.resolve('/repo');

const config: LoadedConfig = {
  ...parseConfig({
    models: { parse: 'haiku', plan: 'opus', repair: 'sonnet', summarize: 'haiku' },
    usage: { maxPerRun: 50 },
    target: { stagingUrl: 'https://verdictqa.vercel.app' },
    jira: { baseUrl: 'https://example.atlassian.net', email: 'qa@example.com' },
  }),
  secrets: {},
  source: path.join(root, 'qa.config.yaml'),
};

/** A finished run: one pass, one real bug. */
const testRun: TestRun = {
  runId: '20270105-100000-abcd',
  startedAt: '2027-01-05T10:00:00.000Z',
  durationMs: 9000,
  baseUrl: 'https://verdictqa.vercel.app',
  files: ['runs/jobs/1/tests/qa/PD-2.spec.ts'],
  counts: { total: 2, passed: 1, realBugs: 1, attention: 0, vague: 0 },
  results: [
    {
      ticketKey: 'PD-2',
      criterionId: 'AC1',
      title: 'Delete opens a dialog',
      status: 'pass',
      durationMs: 800,
      screenshots: [],
    },
    {
      ticketKey: 'PD-2',
      criterionId: 'AC4',
      title: 'Confirming removes the item',
      status: 'fail',
      durationMs: 6000,
      screenshots: ['runs/r/artifacts/ac4/test-failed-1.png'],
      triage: { verdict: 'real_bug', reason: 'The item | is still listed.' },
    },
  ],
  errors: [],
  dir: 'runs/r',
  resultsFile: 'runs/r/results.json',
  usage: {
    maxCalls: 50,
    total: { calls: 1, tokens: 3400, costUsd: 0.014 },
    byStep: { repair: { calls: 1, tokens: 3400, costUsd: 0.014 } },
  },
};

describe('runComment', () => {
  it('builds a table with ✓ / ✗, the triage reason, screenshots and usage', () => {
    const body = runComment({
      ticket: 'PD-2',
      sha: 'abc123def456',
      url: 'https://verdictqa.vercel.app',
      source: 'staging',
      run: testRun,
    });
    expect(body.startsWith(COMMENT_MARKER)).toBe(true);
    expect(body).toContain('### VerdictQA · PD-2 · ✗ 1 real bug found');
    expect(body).toContain('Tested https://verdictqa.vercel.app (staging) at `abc123d`');
    expect(body).toContain('| ✓ | AC1 Delete opens a dialog | passed |');
    expect(body).toContain(
      '| ✗ | AC4 Confirming removes the item | **real bug:** The item \\| is still listed. |',
    );
    expect(body).toContain('- AC4: `runs/r/artifacts/ac4/test-failed-1.png`');
    expect(body).toContain('Usage: 1 of 50 model calls (repair 1)');
  });
});

describe('workOnce', () => {
  let store: JobStore;
  let github: { upsertComment: ReturnType<typeof vi.fn>; downloadDir: ReturnType<typeof vi.fn> };
  let deps: WorkerDeps;
  let runTickets: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    store = new JobStore(':memory:');
    github = {
      upsertComment: vi.fn(async () => 'https://github.com/o/r/pull/5#issuecomment-1'),
      downloadDir: vi.fn(async (_target, _dir, dest: string) => [path.join(dest, 'PD-2.spec.ts')]),
    };
    runTickets = vi.fn(async (_keys: string[], _options: RunTicketsOptions) => ({
      specs: [],
      run: testRun,
    }));
    deps = {
      github: github as unknown as GitHubPort,
      config,
      root,
      getTicket: vi.fn(),
      headers: {},
      runTickets: runTickets as unknown as WorkerDeps['runTickets'],
      // Vercel protection check: the app answers normally.
      fetch: vi.fn<typeof fetch>(async () => new Response('ok')),
    };
  });
  afterEach(() => store.close());

  const addJob = (ticket?: string) =>
    store.add({
      repo: 'HuzaifaMehboob/VerdictQA',
      pr: 5,
      sha: 'abc123def456',
      installationId: 4242,
      ...(ticket && { ticket }),
    });

  it('returns false when the queue is empty', async () => {
    expect(await workOnce(store, deps)).toBe(false);
  });

  it("runs the ticket against the staging URL with the PR's tests and comments the results", async () => {
    addJob('PD-2');
    expect(await workOnce(store, deps)).toBe(true);

    const testsDir = path.join(root, 'runs', 'jobs', '1', 'tests', 'qa');
    expect(github.downloadDir).toHaveBeenCalledWith(
      expect.objectContaining({ sha: 'abc123def456' }),
      'tests/qa',
      testsDir,
    );
    const [keys, options] = runTickets.mock.calls[0]!;
    expect(keys).toEqual(['PD-2']);
    expect(options).toMatchObject({
      baseUrl: 'https://verdictqa.vercel.app',
      testsDir,
      root,
      models: config.models,
    });

    const body = github.upsertComment.mock.calls[0]![1] as string;
    expect(body).toContain('✗ 1 real bug found');
    expect(store.get(1)).toMatchObject({ status: 'done', url: 'https://verdictqa.vercel.app' });
  });

  it('comments "No Jira ticket found" for a job without a ticket, without running anything', async () => {
    addJob();
    await workOnce(store, deps);
    expect(github.upsertComment.mock.calls[0]![1]).toContain('No Jira ticket found');
    expect(runTickets).not.toHaveBeenCalled();
    expect(store.get(1)!.status).toBe('done');
  });

  it('comments why when there is no test URL', async () => {
    addJob('PD-2');
    await workOnce(store, { ...deps, config: { ...config, target: { allowProduction: false } } });
    expect(github.upsertComment.mock.calls[0]![1]).toContain('Could not test PD-2: no test URL');
    expect(runTickets).not.toHaveBeenCalled();
  });

  it(`retries a crashed job and gives up after ${MAX_ATTEMPTS} tries with a failure comment`, async () => {
    addJob('PD-2');
    runTickets.mockRejectedValue(new Error('Playwright crashed'));
    for (let i = 0; i < MAX_ATTEMPTS; i++) await workOnce(store, deps);

    expect(runTickets).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    expect(store.get(1)).toMatchObject({ status: 'failed', error: 'Playwright crashed' });
    expect(github.upsertComment).toHaveBeenCalledOnce();
    expect(github.upsertComment.mock.calls[0]![1]).toContain(
      'The run crashed 3 times and was given up: Playwright crashed',
    );
    expect(await workOnce(store, deps)).toBe(false);
  });
});
