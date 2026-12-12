import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from './client';
import { upsertRepo } from './repos';
import { artifacts, repos, results, runs } from './schema';

/**
 * Saves every test run (QA-17): a `runs` row when the run starts, then its
 * results and artifacts when it ends. Takes plain data so it does not depend
 * on the engine's types.
 */

export interface StartRunInput {
  jobId?: number;
  /** owner/name */
  repo: string;
  installationId: number;
  pr: number;
  ticket: string;
  sha: string;
  url: string;
}

export interface ResultInput {
  criterionId?: string;
  text: string;
  status: 'pass' | 'fail' | 'skip';
  verdict?: 'real_bug' | 'broken_test' | 'unknown';
  reason?: string;
  repaired?: boolean;
  durationMs: number;
  artifacts: { type: 'screenshot' | 'trace'; path: string }[];
}

export interface FinishRunInput {
  engineRunId: string;
  usage?: { calls: number; tokens: number; costUsd: number };
  /** Usage per step (parse, plan, repair, summarize). */
  usageByStep?: Record<string, { calls: number; tokens: number; costUsd: number }>;
  /** The spec file the run used, for showing each criterion's test code. */
  specSource?: string;
  results: ResultInput[];
}

export type RunOutcome = 'passed' | 'real_bug' | 'attention';

export interface RunFilter {
  /** Only runs of these repos (the ones the viewer can reach). */
  repos: string[];
  repo?: string;
  ticket?: string;
  /** An outcome, or a status for runs that did not finish normally. */
  result?: RunOutcome | 'running' | 'crashed';
  page?: number;
  pageSize?: number;
}

export type RunListItem = typeof runs.$inferSelect & { repo: string };

/** Counts and outcome over a run's results, stored on the run for the runs list. */
export function summarizeResults(input: Pick<ResultInput, 'status' | 'verdict'>[]) {
  const total = input.length;
  const passed = input.filter((r) => r.status === 'pass').length;
  const realBugs = input.filter((r) => r.status === 'fail' && r.verdict === 'real_bug').length;
  const attention = input.filter((r) => r.status === 'fail' && r.verdict !== 'real_bug').length;
  const outcome: RunOutcome = realBugs > 0 ? 'real_bug' : attention > 0 ? 'attention' : 'passed';
  return { total, passed, realBugs, attention, outcome };
}

export type RunRecord = typeof runs.$inferSelect & {
  repo: string;
  results: (typeof results.$inferSelect & { artifacts: (typeof artifacts.$inferSelect)[] })[];
};

const now = () => new Date().toISOString();

export class RunStore {
  constructor(private readonly db: Db) {}

  /** Creates the run's row as `running`. Returns its id. */
  start(input: StartRunInput): number {
    const repoId = upsertRepo(this.db, input.repo, input.installationId);
    const { id } = this.db
      .insert(runs)
      .values({
        jobId: input.jobId ?? null,
        repoId,
        pr: input.pr,
        ticket: input.ticket,
        sha: input.sha,
        url: input.url,
        startedAt: now(),
      })
      .returning({ id: runs.id })
      .get();
    return id;
  }

  /** Marks the run finished and stores one result per criterion and one artifact per file. */
  finish(id: number, input: FinishRunInput): void {
    this.db.transaction((tx) => {
      tx.update(runs)
        .set({
          status: 'finished',
          engineRunId: input.engineRunId,
          usageCalls: input.usage?.calls ?? null,
          usageTokens: input.usage?.tokens ?? null,
          usageCostUsd: input.usage?.costUsd ?? null,
          usageByStep: input.usageByStep ?? null,
          specSource: input.specSource ?? null,
          ...summarizeResults(input.results),
          finishedAt: now(),
        })
        .where(eq(runs.id, id))
        .run();
      for (const result of input.results) {
        const row = tx
          .insert(results)
          .values({
            runId: id,
            criterionId: result.criterionId ?? null,
            text: result.text,
            status: result.status,
            verdict: result.verdict ?? null,
            reason: result.reason ?? null,
            repaired: result.repaired ?? null,
            durationMs: result.durationMs,
          })
          .returning({ id: results.id })
          .get();
        for (const artifact of result.artifacts) {
          tx.insert(artifacts)
            .values({ runId: id, resultId: row.id, ...artifact })
            .run();
        }
      }
    });
  }

  /** A page of runs, newest first, limited to `filter.repos`. */
  list(filter: RunFilter): { runs: RunListItem[]; total: number; page: number; pageSize: number } {
    const page = Math.max(1, filter.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 20));
    if (filter.repos.length === 0) return { runs: [], total: 0, page, pageSize };

    const conditions = [inArray(repos.name, filter.repos)];
    if (filter.repo) conditions.push(eq(repos.name, filter.repo));
    if (filter.ticket) conditions.push(eq(runs.ticket, filter.ticket.trim().toUpperCase()));
    if (filter.result === 'running' || filter.result === 'crashed') {
      conditions.push(eq(runs.status, filter.result));
    } else if (filter.result) {
      conditions.push(eq(runs.outcome, filter.result));
    }
    const where = and(...conditions);

    const rows = this.db
      .select({ run: runs, repo: repos.name })
      .from(runs)
      .innerJoin(repos, eq(runs.repoId, repos.id))
      .where(where)
      .orderBy(desc(runs.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .all();
    const [{ count }] = this.db
      .select({ count: sql<number>`count(*)` })
      .from(runs)
      .innerJoin(repos, eq(runs.repoId, repos.id))
      .where(where)
      .all() as [{ count: number }];
    return { runs: rows.map((r) => ({ ...r.run, repo: r.repo })), total: count, page, pageSize };
  }

  crash(id: number, error: string): void {
    this.db
      .update(runs)
      .set({ status: 'crashed', error, finishedAt: now() })
      .where(eq(runs.id, id))
      .run();
  }

  /**
   * Marks every running run crashed. Called when the worker starts: there is
   * one worker, so a run still running was left by a worker that stopped
   * mid-run. Returns how many runs it changed.
   */
  crashRunning(error: string): number {
    return this.db
      .update(runs)
      .set({ status: 'crashed', error, finishedAt: now() })
      .where(eq(runs.status, 'running'))
      .run().changes;
  }

  /** A run with its repo name, results (in order) and each result's artifacts. */
  get(id: number): RunRecord | undefined {
    const row = this.db
      .select({ run: runs, repo: repos.name })
      .from(runs)
      .innerJoin(repos, eq(runs.repoId, repos.id))
      .where(eq(runs.id, id))
      .get();
    if (!row) return undefined;
    const runResults = this.db
      .select()
      .from(results)
      .where(eq(results.runId, id))
      .orderBy(asc(results.id))
      .all();
    const files = runResults.length
      ? this.db
          .select()
          .from(artifacts)
          .where(
            inArray(
              artifacts.resultId,
              runResults.map((r) => r.id),
            ),
          )
          .orderBy(asc(artifacts.id))
          .all()
      : [];
    return {
      ...row.run,
      repo: row.repo,
      results: runResults.map((r) => ({
        ...r,
        artifacts: files.filter((f) => f.resultId === r.id),
      })),
    };
  }
}
