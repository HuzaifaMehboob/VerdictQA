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
  RunStore,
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
    expect(tables).toEqual(['artifacts', 'credentials', 'jobs', 'repos', 'results', 'runs']);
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
    expect(findRepo(db, repo)).toMatchObject({ installationId: 4242, enabled: true });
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

  it('records the tested URL when a job finishes', () => {
    const store = new JobStore(db);
    store.add(job(1, 'PD-1'));
    store.takeNext();
    store.finish(1, 'https://preview.vercel.app');
    expect(store.get(1)).toMatchObject({ status: 'done', url: 'https://preview.vercel.app' });
  });
});

describe('RunStore', () => {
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
