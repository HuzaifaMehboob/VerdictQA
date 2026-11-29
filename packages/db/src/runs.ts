import { asc, eq, inArray } from 'drizzle-orm';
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
  results: ResultInput[];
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

  crash(id: number, error: string): void {
    this.db
      .update(runs)
      .set({ status: 'crashed', error, finishedAt: now() })
      .where(eq(runs.id, id))
      .run();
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
