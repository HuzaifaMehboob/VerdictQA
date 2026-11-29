import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * The jobs table (QA-14): the webhook server adds a job per labelled PR, and
 * the worker takes the oldest queued one and runs it. Plain SQLite through
 * Node's built-in driver for now; week 7 moves to Drizzle.
 */

export type JobStatus = 'queued' | 'running' | 'done' | 'failed';

export interface NewJob {
  /** owner/name */
  repo: string;
  pr: number;
  sha: string;
  /** Missing when no Jira key was found: the worker then posts a "no ticket" comment. */
  ticket?: string;
  /** The GitHub App installation that sent the webhook; needed to comment on the PR. */
  installationId: number;
}

export interface Job extends NewJob {
  id: number;
  status: JobStatus;
  /** How many times the worker has started this job. */
  attempts: number;
  /** The URL the tests ran against, once known. */
  url?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

/** A crashed job is tried this many times in total: the first run plus 2 retries. */
export const MAX_ATTEMPTS = 3;

interface Row {
  id: number;
  repo: string;
  pr: number;
  sha: string;
  ticket: string | null;
  installation_id: number;
  status: JobStatus;
  attempts: number;
  url: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

const toJob = (row: Row): Job => ({
  id: row.id,
  repo: row.repo,
  pr: row.pr,
  sha: row.sha,
  ...(row.ticket !== null && { ticket: row.ticket }),
  installationId: row.installation_id,
  status: row.status,
  attempts: row.attempts,
  ...(row.url !== null && { url: row.url }),
  ...(row.error !== null && { error: row.error }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export class JobStore {
  private readonly db: DatabaseSync;

  /** Opens (and creates if needed) the database. Use ':memory:' in tests. */
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    // The API and the worker are separate processes sharing this file.
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo TEXT NOT NULL,
        pr INTEGER NOT NULL,
        sha TEXT NOT NULL,
        ticket TEXT,
        installation_id INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        attempts INTEGER NOT NULL DEFAULT 0,
        url TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);
  }

  add(job: NewJob): Job {
    const now = new Date().toISOString();
    const row = this.db
      .prepare(
        `INSERT INTO jobs (repo, pr, sha, ticket, installation_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(job.repo, job.pr, job.sha, job.ticket ?? null, job.installationId, now, now);
    return toJob(row as unknown as Row);
  }

  get(id: number): Job | undefined {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
    return row ? toJob(row as unknown as Row) : undefined;
  }

  /** Marks the oldest queued job as running and returns it (one job at a time). */
  takeNext(): Job | undefined {
    const row = this.db
      .prepare(
        `UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ?
         WHERE id = (SELECT id FROM jobs WHERE status = 'queued' ORDER BY id LIMIT 1)
         RETURNING *`,
      )
      .get(new Date().toISOString());
    return row ? toJob(row as unknown as Row) : undefined;
  }

  finish(id: number, url?: string): void {
    this.db
      .prepare(
        `UPDATE jobs SET status = 'done', url = ?, error = NULL, updated_at = ? WHERE id = ?`,
      )
      .run(url ?? null, new Date().toISOString(), id);
  }

  /**
   * Records a crash. The job goes back to the queue until it has had
   * {@link MAX_ATTEMPTS} tries, then it is marked failed.
   * Returns the job's new status.
   */
  fail(id: number, error: string): JobStatus {
    const row = this.db
      .prepare(
        `UPDATE jobs SET status = CASE WHEN attempts >= ? THEN 'failed' ELSE 'queued' END,
           error = ?, updated_at = ?
         WHERE id = ? RETURNING status`,
      )
      .get(MAX_ATTEMPTS, error, new Date().toISOString(), id) as { status: JobStatus };
    return row.status;
  }

  close(): void {
    this.db.close();
  }
}
