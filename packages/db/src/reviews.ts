import { and, asc, count, desc, eq, gte, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import type { Level } from '@qa/shared/settings';
import type { Db } from './client';
import { MAX_ATTEMPTS } from './jobs';
import { upsertRepo } from './repos';
import {
  findingReactions,
  findings,
  repos,
  reviews,
  type ReviewCallUsage,
  type StoredOverviewRow,
} from './schema';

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
  trigger: 'label' | 'comment' | 'push' | 'closed';
  /** The level asked for in an `@verdictqa review <level>` comment, for this run only. */
  level?: Level;
}

export interface Review extends Omit<NewReview, 'level'> {
  id: number;
  /** Whether the agent is switched on for the repo; the worker skips it otherwise. */
  repoEnabled: boolean;
  status: ReviewStatus;
  attempts: number;
  requestedLevel?: Level;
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
  /** A replacement for the commented line, posted as a GitHub suggestion. */
  suggestion?: string;
  /** The finding's type from a fixed list, for team feedback. */
  kind?: string;
  /** Posted inline on its line, or listed in the summary. */
  inline: boolean;
}

/** A finding whose GitHub comment can carry reactions. */
export interface FeedbackTarget {
  id: number;
  commentId: number;
}

/** A finding already posted on a PR, for not posting it again. */
export interface PostedFinding {
  path: string;
  line: number;
  title: string;
  severity: Severity;
  kind: string;
  body: string;
  inline: boolean;
  commentId?: number;
  /** The head sha of the review that posted it. */
  headSha: string;
}

export interface UsageInput {
  calls: number;
  tokens: number;
  costUsd: number;
}

/** What a review found, saved before it is posted. */
export interface ReviewResultInput {
  headSha: string;
  summary: string;
  /** This attempt's calls, added to those of failed attempts. */
  usage?: UsageInput;
  /** Every model call of the review, for tracing cost. */
  usageDetail?: ReviewCallUsage[];
  /** 0 (do not merge) to 5 (safe to merge). */
  confidence?: number;
  /** One line on why the confidence is what it is. */
  confidenceReason?: string;
  /** The overview the comment was built from. */
  overview?: StoredOverviewRow;
  /** A hash of each reviewable file's diff, so the next review skips unchanged files. */
  fileHashes: Record<string, string>;
  findings: FindingInput[];
  /** The level the review ran at, where it came from, and the risk score behind an automatic one. */
  level?: { level: Level; source: string; score?: number; reasons: string[] };
}

export interface FinishReviewInput extends ReviewResultInput {
  reviewUrl: string;
}

/** One row of the dashboard's reviews list, with its findings. */
export interface ReviewListItem {
  id: number;
  repo: string;
  pr: number;
  trigger: NewReview['trigger'];
  status: ReviewStatus;
  headSha: string | null;
  summary: string | null;
  confidence: number | null;
  reviewUrl: string | null;
  usage: { calls: number; costUsd: number } | null;
  /** Why it was skipped or failed. */
  error: string | null;
  level: string | null;
  levelSource: string | null;
  autoScore: number | null;
  autoReasons: string[] | null;
  createdAt: string;
  finishedAt: string | null;
  findings: (Omit<FindingInput, 'suggestion' | 'kind'> & {
    id: number;
    kind: string | null;
    thumbsUp: number;
    thumbsDown: number;
    addressed: boolean | null;
  })[];
}

/** When team 👎 turn a finding kind off for a repo (see suppressedKinds). */
export const FEEDBACK_RULE = { minDown: 3, minPeople: 2, days: 90 } as const;

/** A 👍 or 👎 on a finding's comment, as read from GitHub. */
export interface Reaction {
  user: string;
  content: '+1' | '-1';
  /** ISO time the reaction was made. */
  at: string;
}

const now = () => new Date().toISOString();

function addUsage(db: Pick<Db, 'update'>, id: number, usage: UsageInput | undefined): void {
  if (!usage || usage.calls === 0) return;
  db.update(reviews)
    .set({
      usageCalls: sql`coalesce(${reviews.usageCalls}, 0) + ${usage.calls}`,
      usageTokens: sql`coalesce(${reviews.usageTokens}, 0) + ${usage.tokens}`,
      usageCostUsd: sql`coalesce(${reviews.usageCostUsd}, 0) + ${usage.costUsd}`,
    })
    .where(eq(reviews.id, id))
    .run();
}

export class ReviewStore {
  constructor(private readonly db: Db) {}

  /**
   * Queues a review, unless one for the same PR is already waiting: a label and
   * a comment a moment apart would otherwise review the PR twice.
   */
  add(review: NewReview): Review {
    const repoId = upsertRepo(this.db, review.repo, review.installationId);
    const waiting = this.db
      .select({ id: reviews.id, trigger: reviews.trigger })
      .from(reviews)
      .where(
        and(eq(reviews.repoId, repoId), eq(reviews.pr, review.pr), eq(reviews.status, 'queued')),
      )
      .get();
    if (waiting) {
      // A new level request replaces the old one; a request without one leaves it.
      // A comment or label also takes over a waiting push: the worker treats those as explicit.
      const explicit = review.trigger === 'comment' || review.trigger === 'label';
      const set = {
        ...(review.level && { requestedLevel: review.level }),
        ...(explicit && waiting.trigger === 'push' && { trigger: review.trigger }),
      };
      if (Object.keys(set).length > 0) {
        this.db
          .update(reviews)
          .set({ ...set, updatedAt: now() })
          .where(eq(reviews.id, waiting.id))
          .run();
      }
      return this.get(waiting.id)!;
    }
    const { id } = this.db
      .insert(reviews)
      .values({
        repoId,
        pr: review.pr,
        trigger: review.trigger,
        requestedLevel: review.level ?? null,
        updatedAt: now(),
      })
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
      ...(review.requestedLevel !== null && { requestedLevel: review.requestedLevel as Level }),
      ...(review.headSha !== null && { headSha: review.headSha }),
      ...(review.reviewUrl !== null && { reviewUrl: review.reviewUrl }),
      ...(review.error !== null && { error: review.error }),
      createdAt: review.createdAt,
    };
  }

  /** The reviews waiting in the queue, oldest first (read only). */
  queued(): Review[] {
    return this.db
      .select({ id: reviews.id })
      .from(reviews)
      .where(eq(reviews.status, 'queued'))
      .orderBy(asc(reviews.id))
      .all()
      .map(({ id }) => this.get(id)!);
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
  finish(id: number, { reviewUrl, ...result }: FinishReviewInput): void {
    this.saveResult(id, result);
    this.markPosted(id, reviewUrl);
  }

  /**
   * Saves what a review found, just before it is posted. The review is not done yet, so
   * nothing else reads it; if the worker dies after posting, the retry finds the results
   * here instead of reviewing and posting again. A new attempt's result replaces it.
   */
  saveResult(id: number, input: ReviewResultInput): void {
    this.db.transaction((tx) => {
      addUsage(tx, id, input.usage);
      tx.delete(findings).where(eq(findings.reviewId, id)).run();
      tx.update(reviews)
        .set({
          headSha: input.headSha,
          summary: input.summary,
          usageDetail: input.usageDetail ?? null,
          confidence: input.confidence ?? null,
          confidenceReason: input.confidenceReason ?? null,
          overview: input.overview ?? null,
          fileHashes: input.fileHashes,
          level: input.level?.level ?? null,
          levelSource: input.level?.source ?? null,
          autoScore: input.level?.score ?? null,
          autoReasons: input.level?.reasons ?? null,
          updatedAt: now(),
        })
        .where(eq(reviews.id, id))
        .run();
      if (input.findings.length > 0) {
        tx.insert(findings)
          .values(
            input.findings.map((finding) => ({
              reviewId: id,
              ...finding,
              suggestion: finding.suggestion ?? null,
              kind: finding.kind ?? null,
            })),
          )
          .run();
      }
    });
  }

  /** Closes a review whose result was saved and is now on the PR. */
  markPosted(id: number, reviewUrl: string): void {
    this.db
      .update(reviews)
      .set({ status: 'done', reviewUrl, error: null, updatedAt: now(), finishedAt: now() })
      .where(eq(reviews.id, id))
      .run();
  }

  /** Whether an earlier attempt got as far as saving its result, so it may have been posted. */
  hasSavedResult(id: number): boolean {
    const row = this.db
      .select({ fileHashes: reviews.fileHashes })
      .from(reviews)
      .where(eq(reviews.id, id))
      .get();
    return row?.fileHashes != null;
  }

  /** Adds the calls of an attempt that failed: they were made, so they count in the budget. */
  addUsage(id: number, usage: UsageInput): void {
    addUsage(this.db, id, usage);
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

  /**
   * Treats every running review as crashed, as {@link fail} does. Called when
   * the worker starts: there is one worker, so a review still running was left
   * by a worker that stopped mid-run. Returns each changed review and its new status.
   */
  requeueRunning(error: string): { id: number; status: ReviewStatus }[] {
    return this.db
      .update(reviews)
      .set({
        status: sql`CASE WHEN ${reviews.attempts} >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'queued' END`,
        error,
        updatedAt: now(),
      })
      .where(eq(reviews.status, 'running'))
      .returning({ id: reviews.id, status: reviews.status })
      .all();
  }

  /** The file hashes of the PR's latest finished review, if any recorded them. */
  lastFileHashes(repo: string, pr: number): Record<string, string> | undefined {
    const row = this.db
      .select({ fileHashes: reviews.fileHashes })
      .from(reviews)
      .innerJoin(repos, eq(reviews.repoId, repos.id))
      .where(
        and(
          eq(repos.name, repo),
          eq(reviews.pr, pr),
          eq(reviews.status, 'done'),
          isNotNull(reviews.fileHashes),
        ),
      )
      .orderBy(desc(reviews.id))
      .limit(1)
      .get();
    return row?.fileHashes ?? undefined;
  }

  /** The overview of the PR's newest finished review that stored one. */
  lastOverview(repo: string, pr: number): StoredOverviewRow | undefined {
    const row = this.db
      .select({ overview: reviews.overview })
      .from(reviews)
      .innerJoin(repos, eq(reviews.repoId, repos.id))
      .where(
        and(
          eq(repos.name, repo),
          eq(reviews.pr, pr),
          eq(reviews.status, 'done'),
          isNotNull(reviews.overview),
        ),
      )
      .orderBy(desc(reviews.id))
      .limit(1)
      .get();
    return row?.overview ?? undefined;
  }

  /** Model calls the repo's reviews made since the start of `now`'s calendar month (UTC). */
  callsThisMonth(repo: string, now = new Date()): number {
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
    const row = this.db
      .select({ calls: sql<number>`coalesce(sum(${reviews.usageCalls}), 0)` })
      .from(reviews)
      .innerJoin(repos, eq(reviews.repoId, repos.id))
      .where(and(eq(repos.name, repo), gte(reviews.createdAt, monthStart)))
      .get();
    return Number(row?.calls ?? 0);
  }

  /** Reviews of the given repos, newest first, with their findings (QA dashboard, week 15). */
  list(filter: { repos: string[]; repo?: string; page?: number; pageSize?: number }): {
    reviews: ReviewListItem[];
    total: number;
    page: number;
    pageSize: number;
  } {
    const page = Math.max(1, filter.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 20));
    const repoNames = filter.repo
      ? filter.repos.filter((name) => name.toLowerCase() === filter.repo!.toLowerCase())
      : filter.repos;
    if (repoNames.length === 0) return { reviews: [], total: 0, page, pageSize };
    // 'closed' rows only record feedback; they are not reviews to show.
    const where = and(inArray(repos.name, repoNames), ne(reviews.trigger, 'closed'));

    const total = this.db
      .select({ total: count() })
      .from(reviews)
      .innerJoin(repos, eq(reviews.repoId, repos.id))
      .where(where)
      .get()!.total;
    const rows = this.db
      .select({ review: reviews, repo: repos.name })
      .from(reviews)
      .innerJoin(repos, eq(reviews.repoId, repos.id))
      .where(where)
      .orderBy(desc(reviews.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .all();
    const ids = rows.map((row) => row.review.id);
    const found =
      ids.length === 0
        ? []
        : this.db
            .select()
            .from(findings)
            .where(inArray(findings.reviewId, ids))
            .orderBy(asc(findings.id))
            .all();

    return {
      total,
      page,
      pageSize,
      reviews: rows.map(({ review, repo }) => ({
        id: review.id,
        repo,
        pr: review.pr,
        trigger: review.trigger,
        status: review.status,
        headSha: review.headSha,
        summary: review.summary,
        confidence: review.confidence,
        reviewUrl: review.reviewUrl,
        usage:
          review.usageCalls === null
            ? null
            : { calls: review.usageCalls, costUsd: review.usageCostUsd ?? 0 },
        error: review.error,
        level: review.level,
        levelSource: review.levelSource,
        autoScore: review.autoScore,
        autoReasons: review.autoReasons,
        createdAt: review.createdAt,
        finishedAt: review.finishedAt,
        findings: found
          .filter((finding) => finding.reviewId === review.id)
          .map(
            ({
              id,
              path,
              line,
              severity,
              title,
              body,
              inline,
              kind,
              thumbsUp,
              thumbsDown,
              addressed,
            }) => ({
              id,
              path,
              line,
              severity,
              title,
              body,
              inline,
              kind,
              thumbsUp,
              thumbsDown,
              addressed,
            }),
          ),
      })),
    };
  }

  /** Links a review's inline findings to their GitHub comments (matched by file and line). */
  setCommentIds(
    reviewId: number,
    comments: { path: string; line: number; commentId: number }[],
  ): void {
    for (const { path, line, commentId } of comments) {
      this.db
        .update(findings)
        .set({ commentId })
        .where(
          and(
            eq(findings.reviewId, reviewId),
            eq(findings.path, path),
            eq(findings.line, line),
            eq(findings.inline, true),
          ),
        )
        .run();
    }
  }

  /** The repo's most recent findings that have a GitHub comment (optionally one PR's). */
  feedbackTargets(repo: string, options: { pr?: number; limit?: number } = {}): FeedbackTarget[] {
    return this.db
      .select({ id: findings.id, commentId: findings.commentId })
      .from(findings)
      .innerJoin(reviews, eq(findings.reviewId, reviews.id))
      .innerJoin(repos, eq(reviews.repoId, repos.id))
      .where(
        and(
          eq(repos.name, repo),
          isNotNull(findings.commentId),
          options.pr === undefined ? undefined : eq(reviews.pr, options.pr),
        ),
      )
      .orderBy(desc(findings.id))
      .limit(options.limit ?? 30)
      .all() as FeedbackTarget[];
  }

  /** Stores who reacted to a finding's comment, replacing what was read before, and the counts. */
  setReactions(findingId: number, reactions: Reaction[]): void {
    const thumbsUp = reactions.filter((r) => r.content === '+1').length;
    const thumbsDown = reactions.filter((r) => r.content === '-1').length;
    this.db.transaction((tx) => {
      tx.delete(findingReactions).where(eq(findingReactions.findingId, findingId)).run();
      if (reactions.length > 0) {
        tx.insert(findingReactions)
          .values(reactions.map((r) => ({ findingId, user: r.user, content: r.content, at: r.at })))
          .run();
      }
      tx.update(findings).set({ thumbsUp, thumbsDown }).where(eq(findings.id, findingId)).run();
    });
  }

  /**
   * Finding kinds the team turned off for the repo. Counting only reactions of
   * the last {@link FEEDBACK_RULE}.days, a kind is off when it has at least
   * `minDown` 👎 from at least `minPeople` people, and more 👎 than 👍. One
   * stray 👎 can't hide a bug class, and a kind comes back on its own.
   * "other" is never turned off: it is too broad. P0s are reported anyway.
   */
  suppressedKinds(repo: string, now = new Date()): string[] {
    const since = new Date(now.getTime() - FEEDBACK_RULE.days * 86_400_000).toISOString();
    const isDown = sql`${findingReactions.content} = '-1'`;
    return this.db
      .select({ kind: findings.kind })
      .from(findingReactions)
      .innerJoin(findings, eq(findingReactions.findingId, findings.id))
      .innerJoin(reviews, eq(findings.reviewId, reviews.id))
      .innerJoin(repos, eq(reviews.repoId, repos.id))
      .where(
        and(
          eq(repos.name, repo),
          isNotNull(findings.kind),
          ne(findings.kind, 'other'),
          gte(findingReactions.at, since),
        ),
      )
      .groupBy(findings.kind)
      .having(
        and(
          sql`sum(${isDown}) >= ${FEEDBACK_RULE.minDown}`,
          sql`count(distinct case when ${isDown} then ${findingReactions.user} end) >= ${FEEDBACK_RULE.minPeople}`,
          sql`sum(${isDown}) > sum(not ${isDown})`,
        ),
      )
      .all()
      .map((row) => row.kind!);
  }

  /** The PR's findings with the commit each was found at, for deciding which were addressed. */
  findingsAt(repo: string, pr: number): { id: number; path: string; headSha: string }[] {
    return this.db
      .select({ id: findings.id, path: findings.path, headSha: reviews.headSha })
      .from(findings)
      .innerJoin(reviews, eq(findings.reviewId, reviews.id))
      .innerJoin(repos, eq(reviews.repoId, repos.id))
      .where(and(eq(repos.name, repo), eq(reviews.pr, pr), isNotNull(reviews.headSha)))
      .all() as { id: number; path: string; headSha: string }[];
  }

  setAddressed(findingId: number, addressed: boolean): void {
    this.db.update(findings).set({ addressed }).where(eq(findings.id, findingId)).run();
  }

  /** Every finding already posted on the PR, by any earlier review. */
  postedFindings(repo: string, pr: number): PostedFinding[] {
    return this.db
      .select({
        path: findings.path,
        line: findings.line,
        title: findings.title,
        severity: findings.severity,
        kind: findings.kind,
        body: findings.body,
        inline: findings.inline,
        commentId: findings.commentId,
        headSha: reviews.headSha,
      })
      .from(findings)
      .innerJoin(reviews, eq(findings.reviewId, reviews.id))
      .innerJoin(repos, eq(reviews.repoId, repos.id))
      .where(and(eq(repos.name, repo), eq(reviews.pr, pr), eq(reviews.status, 'done')))
      .orderBy(asc(reviews.id), asc(findings.id))
      .all()
      .map(({ commentId, kind, headSha, ...rest }) => ({
        ...rest,
        kind: kind ?? 'other',
        headSha: headSha ?? '',
        ...(commentId !== null && { commentId }),
      }));
  }

  /** The findings a review recorded, in the order they were saved. */
  findings(reviewId: number): (Omit<FindingInput, 'suggestion'> & {
    id: number;
    suggestion: string | null;
  })[] {
    return this.db
      .select({
        id: findings.id,
        path: findings.path,
        line: findings.line,
        severity: findings.severity,
        title: findings.title,
        body: findings.body,
        suggestion: findings.suggestion,
        inline: findings.inline,
      })
      .from(findings)
      .where(eq(findings.reviewId, reviewId))
      .orderBy(asc(findings.id))
      .all();
  }
}
