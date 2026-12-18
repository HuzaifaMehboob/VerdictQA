import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  CredentialStore,
  findRepo,
  JobStore,
  MAX_ATTEMPTS,
  openDb,
  RepoSettingsStore,
  RunStore,
  SessionStore,
  setRepoEnabled,
  findRepos,
  type Db,
} from '../src/index';

const repo = 'HuzaifaMehboob/VerdictQA';
const job = (pr: number, ticket?: string) => ({
  repo,
  pr,
  sha: `sha${pr}`,
  installationId: 4242,
  ...(ticket && { ticket }),
});

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});
afterEach(() => db.$client.close());

describe('openDb', () => {
  it('applies the migrations: every table exists', () => {
    const tables = db.$client
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite%' ORDER BY name",
      )
      .all()
      .map((row) => (row as { name: string }).name);
    expect(tables).toEqual([
      'artifacts',
      'credentials',
      'finding_reactions',
      'findings',
      'graph_files',
      'graph_imports',
      'graph_index_runs',
      'graph_refs',
      'graph_routes',
      'graph_symbols',
      'jobs',
      'repo_settings',
      'repos',
      'results',
      'reviews',
      'runs',
      'sessions',
    ]);
  });

  it('creates the database file and migrates it once (reopening is fine)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'qa-db-'));
    try {
      const file = path.join(dir, 'nested', 'qa.db');
      openDb(file).$client.close();
      const again = openDb(file);
      expect(new JobStore(again).add(job(1, 'PD-1')).id).toBe(1);
      again.$client.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('JobStore', () => {
  it('adds queued jobs and records the repo with its installation', () => {
    const store = new JobStore(db);
    expect(store.add(job(1, 'PD-1'))).toMatchObject({
      id: 1,
      repo,
      installationId: 4242,
      ticket: 'PD-1',
      status: 'queued',
      attempts: 0,
    });
    expect(store.add(job(2)).ticket).toBeUndefined();
    // New repos start switched off until someone turns them on in the dashboard.
    expect(findRepo(db, repo)).toMatchObject({ installationId: 4242, enabled: false });
    expect(store.get(1)!.repoEnabled).toBe(false);
    setRepoEnabled(db, repo, 4242, true);
    expect(store.get(1)!.repoEnabled).toBe(true);
    // A later webhook updates the installation but never switches the repo back off.
    store.add({ ...job(3, 'PD-3'), installationId: 999 });
    expect(findRepo(db, repo)).toMatchObject({ installationId: 999, enabled: true });
  });

  it('hands out the oldest queued job first, one at a time', () => {
    const store = new JobStore(db);
    store.add(job(1, 'PD-1'));
    store.add(job(2, 'PD-2'));
    expect(store.takeNext()).toMatchObject({ id: 1, status: 'running', attempts: 1 });
    expect(store.takeNext()).toMatchObject({ id: 2, status: 'running' });
    expect(store.takeNext()).toBeUndefined();
  });

  it(`retries a crashed job until it has had ${MAX_ATTEMPTS} tries, then marks it failed`, () => {
    const store = new JobStore(db);
    store.add(job(1, 'PD-1'));
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      expect(store.takeNext()?.attempts).toBe(attempt);
      expect(store.fail(1, 'boom')).toBe('queued');
    }
    store.takeNext();
    expect(store.fail(1, 'boom again')).toBe('failed');
    expect(store.get(1)).toMatchObject({ status: 'failed', error: 'boom again' });
  });

  it('puts jobs left running by a stopped worker back in the queue, as a crash', () => {
    const store = new JobStore(db);
    store.add(job(1, 'PD-1'));
    store.add(job(2, 'PD-2'));
    store.add(job(3, 'PD-3'));
    store.takeNext();
    store.takeNext();
    store.finish(2);

    expect(store.requeueRunning('worker restarted')).toEqual([{ id: 1, status: 'queued' }]);
    expect(store.get(1)).toMatchObject({ status: 'queued', error: 'worker restarted' });
    expect(store.get(2)?.status).toBe('done');
    expect(store.get(3)?.status).toBe('queued');
    expect(store.requeueRunning('worker restarted')).toEqual([]);
  });

  it('marks a job left running on its last try failed', () => {
    const store = new JobStore(db);
    store.add(job(1, 'PD-1'));
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      store.takeNext();
      store.requeueRunning('worker restarted');
    }
    store.takeNext();
    expect(store.requeueRunning('worker restarted')).toEqual([{ id: 1, status: 'failed' }]);
    expect(store.get(1)).toMatchObject({ status: 'failed', error: 'worker restarted' });
  });

  it('records the tested URL when a job finishes', () => {
    const store = new JobStore(db);
    store.add(job(1, 'PD-1'));
    store.takeNext();
    store.finish(1, 'https://preview.vercel.app');
    expect(store.get(1)).toMatchObject({ status: 'done', url: 'https://preview.vercel.app' });
  });
});

describe('RunStore', () => {
  it('marks runs left running by a stopped worker crashed', () => {
    const runs = new RunStore(db);
    const start = (pr: number) =>
      runs.start({
        repo,
        installationId: 4242,
        pr,
        ticket: 'PD-2',
        sha: 'abc',
        url: 'https://x.vercel.app',
      });
    const left = start(8);
    const crashed = start(9);
    runs.crash(crashed, 'boom');

    expect(runs.crashRunning('worker restarted')).toBe(1);
    expect(runs.get(left)).toMatchObject({ status: 'crashed', error: 'worker restarted' });
    expect(runs.get(crashed)).toMatchObject({ status: 'crashed', error: 'boom' });
    expect(runs.crashRunning('worker restarted')).toBe(0);
  });

  it('reads a finished run back with its results and artifacts', () => {
    const jobs = new JobStore(db);
    const runs = new RunStore(db);
    const { id: jobId } = jobs.add(job(8, 'PD-2'));

    const id = runs.start({
      jobId,
      repo,
      installationId: 4242,
      pr: 8,
      ticket: 'PD-2',
      sha: 'abc123',
      url: 'https://preview.vercel.app',
    });
    expect(runs.get(id)).toMatchObject({ status: 'running', results: [] });

    runs.finish(id, {
      engineRunId: '20270112-100000-abcd',
      usage: { calls: 1, tokens: 3400, costUsd: 0.016 },
      results: [
        {
          criterionId: 'AC1',
          text: 'Delete opens a dialog',
          status: 'pass',
          durationMs: 800,
          artifacts: [],
        },
        {
          criterionId: 'AC4',
          text: 'Confirming removes the item',
          status: 'fail',
          verdict: 'real_bug',
          reason: 'The item is still listed.',
          durationMs: 6000,
          artifacts: [
            { type: 'screenshot', path: 'runs/r/ac4/test-failed-1.png' },
            { type: 'trace', path: 'runs/r/ac4/trace.zip' },
          ],
        },
      ],
    });

    const run = runs.get(id)!;
    expect(run).toMatchObject({
      repo,
      jobId,
      pr: 8,
      ticket: 'PD-2',
      status: 'finished',
      engineRunId: '20270112-100000-abcd',
      usageCalls: 1,
      usageTokens: 3400,
      usageCostUsd: 0.016,
    });
    expect(run.finishedAt).toBeTruthy();
    expect(run.results.map((r) => [r.criterionId, r.status, r.verdict])).toEqual([
      ['AC1', 'pass', null],
      ['AC4', 'fail', 'real_bug'],
    ]);
    expect(run.results[1]!.artifacts.map((a) => [a.type, a.path])).toEqual([
      ['screenshot', 'runs/r/ac4/test-failed-1.png'],
      ['trace', 'runs/r/ac4/trace.zip'],
    ]);
  });

  it('records a crashed run with its error', () => {
    const runs = new RunStore(db);
    const id = runs.start({ repo, installationId: 1, pr: 1, ticket: 'PD-1', sha: 's', url: 'u' });
    runs.crash(id, 'Playwright crashed');
    expect(runs.get(id)).toMatchObject({ status: 'crashed', error: 'Playwright crashed' });
  });
});

describe('moving the week 6 jobs table', () => {
  it('keeps the old jobs, now linked to their repo', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'qa-legacy-'));
    const file = path.join(dir, 'qa.db');
    try {
      // The plain table week 6 created, with one finished job in it.
      const legacy = new Database(file);
      legacy.exec(`CREATE TABLE jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT NOT NULL, pr INTEGER NOT NULL, sha TEXT NOT NULL,
        ticket TEXT, installation_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
        attempts INTEGER NOT NULL DEFAULT 0, url TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
      legacy
        .prepare(
          `INSERT INTO jobs (repo, pr, sha, ticket, installation_id, status, attempts, url, created_at, updated_at)
           VALUES ('HuzaifaMehboob/VerdictQA', 5, 'abc', 'PD-1', 4242, 'done', 1, 'https://x.vercel.app', 't0', 't1')`,
        )
        .run();
      // A first migration attempt that failed leaves Drizzle's empty bookkeeping table behind.
      legacy.exec(
        'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC)',
      );
      legacy.close();

      const migrated = openDb(file);
      const store = new JobStore(migrated);
      expect(store.get(1)).toMatchObject({
        repo: 'HuzaifaMehboob/VerdictQA',
        installationId: 4242,
        pr: 5,
        ticket: 'PD-1',
        status: 'done',
        url: 'https://x.vercel.app',
      });
      expect(store.add(job(6, 'PD-2')).id).toBe(2);
      migrated.$client.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('CredentialStore', () => {
  const key = randomBytes(32);

  it('stores values encrypted and decrypts them only on get', () => {
    const store = new CredentialStore(db, key);
    store.set('JIRA_API_TOKEN', 'jira-token-value-123');

    const raw = db.$client.prepare('SELECT encrypted_value FROM credentials').get() as {
      encrypted_value: string;
    };
    expect(raw.encrypted_value).toMatch(/^v1:/);
    expect(raw.encrypted_value).not.toContain('jira-token-value-123');
    expect(store.get('JIRA_API_TOKEN')).toBe('jira-token-value-123');
    expect(store.get('MISSING')).toBeUndefined();
  });

  it('updates in place and lists names without values', () => {
    const store = new CredentialStore(db, key);
    store.set('JIRA_API_TOKEN', 'old');
    store.set('JIRA_API_TOKEN', 'new');
    expect(store.get('JIRA_API_TOKEN')).toBe('new');
    expect(store.list()).toEqual([{ name: 'JIRA_API_TOKEN', updatedAt: expect.any(String) }]);
    expect(JSON.stringify(store.list())).not.toContain('new');
    store.delete('JIRA_API_TOKEN');
    expect(store.get('JIRA_API_TOKEN')).toBeUndefined();
  });

  it('cannot read values with another key', () => {
    new CredentialStore(db, key).set('JIRA_API_TOKEN', 'secret');
    expect(() => new CredentialStore(db, randomBytes(32)).get('JIRA_API_TOKEN')).toThrow(
      /ENCRYPTION_KEY is not the key/,
    );
  });
});

describe('SessionStore', () => {
  const key = randomBytes(32);
  const user = { githubUserId: 42, login: 'octo', avatarUrl: 'https://avatars/x' };

  it('returns a cookie token, stores only its hash, and the GitHub token encrypted', () => {
    const store = new SessionStore(db, key);
    const token = store.create(user, 'ghu_usertoken123');
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const raw = db.$client
      .prepare('SELECT token_hash, encrypted_github_token FROM sessions')
      .get() as {
      token_hash: string;
      encrypted_github_token: string;
    };
    expect(raw.token_hash).not.toBe(token);
    expect(raw.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(raw.encrypted_github_token).not.toContain('ghu_usertoken123');

    expect(store.get(token)).toMatchObject({ ...user, githubToken: 'ghu_usertoken123' });
  });

  it('rejects unknown, missing, expired and deleted sessions', () => {
    const store = new SessionStore(db, key);
    const token = store.create(user, 't', new Date('2027-01-01T00:00:00Z'));
    expect(store.get(undefined)).toBeUndefined();
    expect(store.get('not-a-token')).toBeUndefined();
    expect(store.get(token, new Date('2027-01-07T23:00:00Z'))).toBeDefined();
    expect(store.get(token, new Date('2027-01-08T00:00:01Z'))).toBeUndefined();

    const fresh = store.create(user, 't');
    store.delete(fresh);
    expect(store.get(fresh)).toBeUndefined();
  });
});

describe('findRepos', () => {
  it('returns the stored repos by name', () => {
    setRepoEnabled(db, 'o/a', 1, true);
    const found = findRepos(db, ['o/a', 'o/missing']);
    expect([...found.keys()]).toEqual(['o/a']);
    expect(found.get('o/a')!.enabled).toBe(true);
    expect(findRepos(db, []).size).toBe(0);
  });
});

describe('RunStore summary and list', () => {
  const finishRun = (
    runs: RunStore,
    ticket: string,
    repo: string,
    results: { status: 'pass' | 'fail'; verdict?: 'real_bug' | 'broken_test' }[],
  ) => {
    const id = runs.start({ repo, installationId: 7, pr: 1, ticket, sha: 's', url: 'u' });
    runs.finish(id, {
      engineRunId: `run-${id}`,
      usageByStep: { repair: { calls: 1, tokens: 100, costUsd: 0.01 } },
      specSource: "test('[PD-1#AC1] x', async () => {});",
      results: results.map((r, i) => ({
        ...r,
        criterionId: `AC${i + 1}`,
        text: 't',
        durationMs: 1,
        artifacts: [],
      })),
    });
    return id;
  };

  it('stores counts, outcome, usage per step and the spec on finish', () => {
    const runs = new RunStore(db);
    const id = finishRun(runs, 'PD-2', 'o/a', [
      { status: 'pass' },
      { status: 'pass' },
      { status: 'fail', verdict: 'real_bug' },
      { status: 'fail', verdict: 'broken_test' },
    ]);
    expect(runs.get(id)).toMatchObject({
      total: 4,
      passed: 2,
      realBugs: 1,
      attention: 1,
      outcome: 'real_bug',
      usageByStep: { repair: { calls: 1, tokens: 100, costUsd: 0.01 } },
      specSource: "test('[PD-1#AC1] x', async () => {});",
    });
  });

  it('lists newest first, only for the given repos, with filters and pages', () => {
    const runs = new RunStore(db);
    finishRun(runs, 'PD-1', 'o/a', [{ status: 'pass' }]);
    finishRun(runs, 'PD-2', 'o/a', [{ status: 'fail', verdict: 'real_bug' }]);
    finishRun(runs, 'PD-2', 'o/b', [{ status: 'pass' }]);
    finishRun(runs, 'PD-9', 'o/secret', [{ status: 'pass' }]);
    const crashed = runs.start({
      repo: 'o/a',
      installationId: 7,
      pr: 2,
      ticket: 'PD-3',
      sha: 's',
      url: 'u',
    });
    runs.crash(crashed, 'boom');

    const all = runs.list({ repos: ['o/a', 'o/b'] });
    expect(all.total).toBe(4);
    expect(all.runs.map((r) => [r.repo, r.ticket])).toEqual([
      ['o/a', 'PD-3'],
      ['o/b', 'PD-2'],
      ['o/a', 'PD-2'],
      ['o/a', 'PD-1'],
    ]);
    expect(runs.list({ repos: ['o/a', 'o/b'], repo: 'o/a' }).total).toBe(3);
    expect(runs.list({ repos: ['o/a', 'o/b'], ticket: 'pd-2' }).total).toBe(2);
    expect(
      runs.list({ repos: ['o/a', 'o/b'], result: 'real_bug' }).runs.map((r) => r.ticket),
    ).toEqual(['PD-2']);
    expect(
      runs.list({ repos: ['o/a', 'o/b'], result: 'crashed' }).runs.map((r) => r.ticket),
    ).toEqual(['PD-3']);
    // A repo outside the viewer's list is never returned, even when asked for.
    expect(runs.list({ repos: ['o/a'], repo: 'o/secret' }).total).toBe(0);
    expect(runs.list({ repos: [] }).total).toBe(0);

    const page2 = runs.list({ repos: ['o/a', 'o/b'], page: 2, pageSize: 3 });
    expect(page2).toMatchObject({ total: 4, page: 2, pageSize: 3 });
    expect(page2.runs.map((r) => r.ticket)).toEqual(['PD-1']);
  });
});

describe('RepoSettingsStore', () => {
  it('saves, reads, updates and deletes settings per repo', () => {
    const store = new RepoSettingsStore(db);
    expect(store.get('o/a')).toBeUndefined();
    store.set('o/a', 7, { usage: { maxPerRun: 5 } }, 'octo');
    expect(store.get('o/a')).toMatchObject({
      settings: { usage: { maxPerRun: 5 } },
      updatedBy: 'octo',
    });
    store.set('o/a', 7, { usage: { maxPerRun: 9 } }, 'octo');
    expect(store.get('o/a')!.settings).toEqual({ usage: { maxPerRun: 9 } });
    // Saving settings never switches the repo on.
    expect(findRepo(db, 'o/a')!.enabled).toBe(false);
    store.delete('o/a');
    expect(store.get('o/a')).toBeUndefined();
  });
});
