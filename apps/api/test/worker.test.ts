import path from 'node:path';
import type { RunTicketsOptions, TestRun } from '@qa/engine';
import { parseConfig, type LoadedConfig } from '@qa/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMENT_MARKER, type GitHubPort } from '../src/github/github-app';
import { JobStore, MAX_ATTEMPTS, openDb, RunStore, setRepoEnabled, type Db } from '@qa/db';
import { runComment } from '../src/worker/comment';
import { artifactUrl, workOnce, type WorkerDeps } from '../src/worker/process-job';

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
      screenshots: ['data/artifacts/20270105-100000-abcd/artifacts/ac4/test-failed-1.png'],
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
    calls: [],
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
    expect(body).toContain(
      '- AC4: `data/artifacts/20270105-100000-abcd/artifacts/ac4/test-failed-1.png`',
    );
    expect(body).toContain('Usage: 1 of 50 model calls (repair 1)');
  });
});

describe('artifactUrl', () => {
  const deps = {
    root,
    artifactsDir: path.join(root, 'data', 'artifacts'),
    publicUrl: 'https://qa.example.com',
  };

  it('links a screenshot inside the run folder to GET /artifacts/:runId/...', () => {
    expect(
      artifactUrl(
        deps,
        '20270105-100000-abcd',
        'data/artifacts/20270105-100000-abcd/artifacts/ac4/test-failed-1.png',
      ),
    ).toBe('https://qa.example.com/artifacts/20270105-100000-abcd/artifacts/ac4/test-failed-1.png');
  });

  it('gives no link for a file outside that run', () => {
    expect(artifactUrl(deps, '20270105-100000-abcd', 'runs/other/shot.png')).toBeUndefined();
  });
});

describe('workOnce', () => {
  let db: Db;
  let store: JobStore;
  let runs: RunStore;
  let github: { upsertComment: ReturnType<typeof vi.fn>; downloadDir: ReturnType<typeof vi.fn> };
  let deps: WorkerDeps;
  let runTickets: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    db = openDb(':memory:');
    store = new JobStore(db);
    runs = new RunStore(db);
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
      runs,
      config,
      root,
      artifactsDir: path.join(root, 'data', 'artifacts'),
      publicUrl: 'http://localhost:3000',
      getTicket: vi.fn(),
      headers: {},
      runTickets: runTickets as unknown as WorkerDeps['runTickets'],
      // Vercel protection check: the app answers normally.
      fetch: vi.fn<typeof fetch>(async () => new Response('ok')),
    };
  });
  afterEach(() => db.$client.close());

  const addJob = (ticket?: string, enabled = true) => {
    const job = store.add({
      repo: 'HuzaifaMehboob/VerdictQA',
      pr: 5,
      sha: 'abc123def456',
      installationId: 4242,
      ...(ticket && { ticket }),
    });
    setRepoEnabled(db, job.repo, job.installationId, enabled);
    return job;
  };

  it('skips jobs for a repo that is switched off: no run, no comment', async () => {
    addJob('PD-2', false);
    const log = vi.fn();
    expect(await workOnce(store, { ...deps, log })).toBe(true);
    expect(runTickets).not.toHaveBeenCalled();
    expect(github.upsertComment).not.toHaveBeenCalled();
    expect(store.get(1)!.status).toBe('done');
    expect(log).toHaveBeenCalledWith(
      'job 1: skipped, the agent is switched off for HuzaifaMehboob/VerdictQA',
    );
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
      runsDir: path.join(root, 'data', 'artifacts'),
      baseUrl: 'https://verdictqa.vercel.app',
      testsDir,
      root,
      models: config.models,
    });

    const body = github.upsertComment.mock.calls[0]![1] as string;
    expect(body).toContain('✗ 1 real bug found');
    expect(body).toContain(
      '[test-failed-1.png](http://localhost:3000/artifacts/20270105-100000-abcd/artifacts/ac4/test-failed-1.png)',
    );
    expect(store.get(1)).toMatchObject({ status: 'done', url: 'https://verdictqa.vercel.app' });

    // The run is saved with one result per criterion and the failure's screenshot.
    const saved = runs.get(1)!;
    expect(saved).toMatchObject({
      jobId: 1,
      repo: 'HuzaifaMehboob/VerdictQA',
      pr: 5,
      ticket: 'PD-2',
      status: 'finished',
      engineRunId: testRun.runId,
      usageCalls: 1,
    });
    expect(saved.results.map((r) => [r.criterionId, r.status, r.verdict])).toEqual([
      ['AC1', 'pass', null],
      ['AC4', 'fail', 'real_bug'],
    ]);
    expect(saved.results[1]!.artifacts).toMatchObject([
      {
        type: 'screenshot',
        path: 'data/artifacts/20270105-100000-abcd/artifacts/ac4/test-failed-1.png',
      },
    ]);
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
    await workOnce(store, {
      ...deps,
      config: { ...config, target: { productionUrls: [], allowProduction: false } },
    });
    expect(github.upsertComment.mock.calls[0]![1]).toContain('Could not test PD-2: no test URL');
    expect(runTickets).not.toHaveBeenCalled();
  });

  it("uses the repo's dashboard settings over qa.config.yaml", async () => {
    addJob('PD-2');
    const settings = {
      models: { ...config.models, plan: 'claude-sonnet-5-5' },
      usage: { maxPerRun: 7 },
      target: { stagingUrl: 'https://staging.example.com', productionUrls: [] },
      smoke: { pages: ['/'] },
      review: config.review,
    };
    await workOnce(store, { ...deps, repoSettings: () => settings });

    const [, options] = runTickets.mock.calls[0]!;
    expect(options.models.plan).toBe('claude-sonnet-5-5');
    expect(options.baseUrl).toBe('https://staging.example.com');
    expect(options.usage!.report().maxCalls).toBe(7);
    // The job's tests folder is new each time; triage verdicts must outlive it.
    expect(options.triageCacheDir).toBe(
      path.join(root, 'data', 'triage', 'HuzaifaMehboob', 'VerdictQA'),
    );
  });

  it('posts the summary on the Jira ticket after the PR comment', async () => {
    addJob('PD-2');
    const fetch = vi.fn<typeof globalThis.fetch>(async (url) =>
      String(url).includes('/comment')
        ? Response.json({ id: '10042' }, { status: 201 })
        : new Response('ok'),
    );
    const withJira = { ...config, secrets: { jiraApiToken: 'token' } };
    await workOnce(store, { ...deps, config: withJira, fetch });

    const jiraCall = fetch.mock.calls.find(([url]) => String(url).includes('/comment'))!;
    expect(String(jiraCall[0])).toBe('https://example.atlassian.net/rest/api/3/issue/PD-2/comment');
    const adf = JSON.stringify(JSON.parse(jiraCall[1]!.body as string));
    expect(adf).toContain('QA run on ');
    expect(adf).toContain('https://github.com/HuzaifaMehboob/VerdictQA/pull/5');
    expect(adf).toContain(': 1/2 criteria passed.');
    expect(adf).toContain('AC4 Confirming removes the item: real bug.');
    expect(github.upsertComment).toHaveBeenCalledOnce();
  });

  it('still comments on the PR when Jira fails, and finishes the job', async () => {
    addJob('PD-2');
    const fetch = vi.fn<typeof globalThis.fetch>(async (url) =>
      String(url).includes('/comment')
        ? Response.json({ errorMessages: ['Issue does not exist'] }, { status: 404 })
        : new Response('ok'),
    );
    const log = vi.fn();
    await workOnce(store, {
      ...deps,
      config: { ...config, secrets: { jiraApiToken: 't' } },
      fetch,
      log,
    });

    expect(github.upsertComment).toHaveBeenCalledOnce();
    expect(store.get(1)!.status).toBe('done');
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/Jira: could not comment on PD-2: .*not found/),
    );
  });

  it('marks the saved run crashed when the run throws', async () => {
    addJob('PD-2');
    runTickets.mockRejectedValueOnce(new Error('Playwright crashed'));
    await workOnce(store, deps);
    expect(runs.get(1)).toMatchObject({ status: 'crashed', error: 'Playwright crashed' });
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
