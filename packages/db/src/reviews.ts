import { and, asc, eq, sql } from 'drizzle-orm';
import type { Db } from './client';
import { MAX_ATTEMPTS } from './jobs';
import { upsertRepo } from './repos';
import { findings, repos, reviews } from './schema';

/**
 * The code review queue (week 13): the webhook server adds a review when a PR
 * is labelled `verdictqa-review` or gets an `@verdictqa review` comment, and
 * the worker takes the oldest queued one. Like jobs, a crash is retried up to
 * {@link MAX_ATTEMPTS} times.
 */

export type ReviewStatus = 'queued' | 'running' | 'done' | 'failed';
export type Severity = 'P0' | 'P1' | 'P2';

export interface NewReview {
  /** owner/name */
  repo: string;
  pr: number;
  installationId: number;
  trigger: 'label' | 'comment';
}

export interface Review extends NewReview {
  id: number;
  /** Whether the agent is switched on for the repo; the worker skips it otherwise. */
  repoEnabled: boolean;
  status: ReviewStatus;
  attempts: number;
  headSha?: string;
  reviewUrl?: string;
  error?: string;
  createdAt: string;
}

export interface FindingInput {
  path: string;
  line: number;
  severity: Severity;
  title: string;
  body: string;
  /** Posted inline on its line, or listed in the summary. */
  inline: boolean;
}

export interface FinishReviewInput {
  headSha: string;
  summary: string;
  reviewUrl: string;
  usage?: { calls: number; tokens: number; costUsd: number };
  findings: FindingInput[];
}

const now = () => new Date().toISOString();

export class ReviewStore {
  constructor(private readonly db: Db) {}

  /**
   * Queues a review, unless one for the same PR is already waiting: a label and
   * a comment a moment apart would otherwise review the PR twice.
   */
  add(review: NewReview): Review {
    const repoId = upsertRepo(this.db, review.repo, review.installationId);
    const waiting = this.db
      .select({ id: reviews.id })
      .from(reviews)
      .where(
        and(eq(reviews.repoId, repoId), eq(reviews.pr, review.pr), eq(reviews.status, 'queued')),
      )
      .get();
    if (waiting) return this.get(waiting.id)!;
    const { id } = this.db
      .insert(reviews)
      .values({ repoId, pr: review.pr, trigger: review.trigger, updatedAt: now() })
      .returning({ id: reviews.id })
      .get();
    return this.get(id)!;
  }

  get(id: number): Review | undefined {
    const row = this.db
      .select({
        review: reviews,
        repo: repos.name,
        installationId: repos.installationId,
        repoEnabled: repos.enabled,
      })
      .from(reviews)
      .innerJoin(repos, eq(reviews.repoId, repos.id))
      .where(eq(reviews.id, id))
      .get();
    if (!row) return undefined;
    const { review } = row;
    return {
      id: review.id,
      repo: row.repo,
      installationId: row.installationId,
      repoEnabled: row.repoEnabled,
      pr: review.pr,
      trigger: review.trigger,
      status: review.status,
      attempts: review.attempts,
      ...(review.headSha !== null && { headSha: review.headSha }),
      ...(review.reviewUrl !== null && { reviewUrl: review.reviewUrl }),
      ...(review.error !== null && { error: review.error }),
      createdAt: review.createdAt,
    };
  }

  /** Marks the oldest queued review as running and returns it. */
  takeNext(): Review | undefined {
    const id = this.db.transaction((tx) => {
      const next = tx
        .select({ id: reviews.id })
        .from(reviews)
        .where(eq(reviews.status, 'queued'))
        .orderBy(asc(reviews.id))
        .limit(1)
        .get();
      if (!next) return undefined;
      tx.update(reviews)
        .set({ status: 'running', attempts: sql`${reviews.attempts} + 1`, updatedAt: now() })
        .where(eq(reviews.id, next.id))
        .run();
      return next.id;
    });
    return id === undefined ? undefined : this.get(id);
  }

  /** Records the posted review and its findings. */
  finish(id: number, input: FinishReviewInput): void {
    this.db.transaction((tx) => {
      tx.update(reviews)
        .set({
          status: 'done',
          headSha: input.headSha,
          summary: input.summary,
          reviewUrl: input.reviewUrl,
          usageCalls: input.usage?.calls ?? null,
          usageTokens: input.usage?.tokens ?? null,
          usageCostUsd: input.usage?.costUsd ?? null,
          error: null,
          updatedAt: now(),
          finishedAt: now(),
        })
        .where(eq(reviews.id, id))
        .run();
      if (input.findings.length > 0) {
        tx.insert(findings)
          .values(input.findings.map((finding) => ({ reviewId: id, ...finding })))
          .run();
      }
    });
  }

  /** Closes a review that will not run (e.g. the repo is switched off), with the reason. */
  skip(id: number, reason: string): void {
    this.db
      .update(reviews)
      .set({ status: 'done', error: reason, updatedAt: now(), finishedAt: now() })
      .where(eq(reviews.id, id))
      .run();
  }

  /** Records a crash: back to the queue until {@link MAX_ATTEMPTS} tries, then failed. */
  fail(id: number, error: string): ReviewStatus {
    const { status } = this.db
      .update(reviews)
      .set({
        status: sql`CASE WHEN ${reviews.attempts} >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'queued' END`,
        error,
        updatedAt: now(),
      })
      .where(eq(reviews.id, id))
      .returning({ status: reviews.status })
      .get()!;
    return status;
  }

  /** The findings a review recorded, in the order they were saved. */
  findings(reviewId: number): (FindingInput & { id: number })[] {
    return this.db
      .select({
        id: findings.id,
        path: findings.path,
        line: findings.line,
        severity: findings.severity,
        title: findings.title,
        body: findings.body,
        inline: findings.inline,
      })
      .from(findings)
      .where(eq(findings.reviewId, reviewId))
      .orderBy(asc(findings.id))
      .all();
  }
}
