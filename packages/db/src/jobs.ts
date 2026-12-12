import { asc, eq, sql } from 'drizzle-orm';
import type { Db } from './client';
import { upsertRepo } from './repos';
import { jobs, repos } from './schema';

/**
 * The job queue (QA-14), now in the Drizzle schema (QA-17): the webhook
 * server adds a job per labelled PR, and the worker takes the oldest queued
 * one and runs it.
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
  /** Whether the agent is switched on for the job's repo; the worker skips it otherwise. */
  repoEnabled: boolean;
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

const now = () => new Date().toISOString();

export class JobStore {
  constructor(private readonly db: Db) {}

  add(job: NewJob): Job {
    const repoId = upsertRepo(this.db, job.repo, job.installationId);
    const { id } = this.db
      .insert(jobs)
      .values({ repoId, pr: job.pr, sha: job.sha, ticket: job.ticket ?? null, updatedAt: now() })
      .returning({ id: jobs.id })
      .get();
    return this.get(id)!;
  }

  get(id: number): Job | undefined {
    const row = this.db
      .select({
        job: jobs,
        repo: repos.name,
        installationId: repos.installationId,
        repoEnabled: repos.enabled,
      })
      .from(jobs)
      .innerJoin(repos, eq(jobs.repoId, repos.id))
      .where(eq(jobs.id, id))
      .get();
    if (!row) return undefined;
    const { job } = row;
    return {
      id: job.id,
      repo: row.repo,
      installationId: row.installationId,
      repoEnabled: row.repoEnabled,
      pr: job.pr,
      sha: job.sha,
      ...(job.ticket !== null && { ticket: job.ticket }),
      status: job.status,
      attempts: job.attempts,
      ...(job.url !== null && { url: job.url }),
      ...(job.error !== null && { error: job.error }),
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  }

  /** Marks the oldest queued job as running and returns it (one job at a time). */
  takeNext(): Job | undefined {
    const id = this.db.transaction((tx) => {
      const next = tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(eq(jobs.status, 'queued'))
        .orderBy(asc(jobs.id))
        .limit(1)
        .get();
      if (!next) return undefined;
      tx.update(jobs)
        .set({ status: 'running', attempts: sql`${jobs.attempts} + 1`, updatedAt: now() })
        .where(eq(jobs.id, next.id))
        .run();
      return next.id;
    });
    return id === undefined ? undefined : this.get(id);
  }

  finish(id: number, url?: string): void {
    this.db
      .update(jobs)
      .set({ status: 'done', url: url ?? null, error: null, updatedAt: now() })
      .where(eq(jobs.id, id))
      .run();
  }

  /**
   * Records a crash. The job goes back to the queue until it has had
   * {@link MAX_ATTEMPTS} tries, then it is marked failed.
   * Returns the job's new status.
   */
  fail(id: number, error: string): JobStatus {
    const { status } = this.db
      .update(jobs)
      .set({
        status: sql`CASE WHEN ${jobs.attempts} >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'queued' END`,
        error,
        updatedAt: now(),
      })
      .where(eq(jobs.id, id))
      .returning({ status: jobs.status })
      .get()!;
    return status;
  }

  /**
   * Treats every running job as crashed, as {@link fail} does. Called when the
   * worker starts: there is one worker, so a job still running was left by a
   * worker that stopped mid-run. Returns each changed job and its new status.
   */
  requeueRunning(error: string): { id: number; status: JobStatus }[] {
    return this.db
      .update(jobs)
      .set({
        status: sql`CASE WHEN ${jobs.attempts} >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'queued' END`,
        error,
        updatedAt: now(),
      })
      .where(eq(jobs.status, 'running'))
      .returning({ id: jobs.id, status: jobs.status })
      .all();
  }
}
