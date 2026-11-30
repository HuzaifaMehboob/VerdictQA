import { and, eq, gte, inArray } from 'drizzle-orm';
import type { Db } from './client';
import { findings, repos, reviews, runs } from './schema';

/**
 * The dashboard's overview: what VerdictQA did over the last `days` days
 * (QA runs, code reviews, model usage), compared with the `days` before, plus
 * a day-by-day series and the latest activity. Only the given repos count.
 * The rows of two periods are small, so they are summed here, not in SQL.
 */

export interface OverviewTotals {
  /** Distinct PRs with a QA run. */
  prsTested: number;
  /** Distinct PRs with a finished code review (a closed-PR feedback pass is not a review). */
  prsReviewed: number;
  runs: number;
  reviews: number;
  calls: number;
  tokens: number;
  costUsd: number;
  realBugs: number;
  findings: number;
  /** Criteria passed out of criteria run, over finished runs. */
  criteriaPassed: number;
  criteriaTotal: number;
}

export interface OverviewDay {
  /** YYYY-MM-DD (UTC) */
  date: string;
  runs: number;
  reviews: number;
  costUsd: number;
}

export interface OverviewActivity {
  type: 'run' | 'review';
  id: number;
  repo: string;
  pr: number;
  /** A run's outcome or status; a review's status. */
  status: string;
  detail: string;
  at: string;
}

export interface Overview {
  days: number;
  current: OverviewTotals;
  previous: OverviewTotals;
  daily: OverviewDay[];
  outcomes: { passed: number; real_bug: number; attention: number; crashed: number };
  severity: { P0: number; P1: number; P2: number };
  recent: OverviewActivity[];
}

const DAY_MS = 86_400_000;

const emptyTotals = (): OverviewTotals => ({
  prsTested: 0,
  prsReviewed: 0,
  runs: 0,
  reviews: 0,
  calls: 0,
  tokens: 0,
  costUsd: 0,
  realBugs: 0,
  findings: 0,
  criteriaPassed: 0,
  criteriaTotal: 0,
});

export function overview(
  db: Db,
  { repos: names, days = 30, now = new Date() }: { repos: string[]; days?: number; now?: Date },
): Overview {
  const span = Math.min(365, Math.max(1, Math.floor(days)));
  // Periods end today (UTC) and are whole days, so the chart has no partial bar at the start.
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const currentStart = new Date(today - (span - 1) * DAY_MS).toISOString();
  const previousStart = new Date(today - (2 * span - 1) * DAY_MS).toISOString();

  const result: Overview = {
    days: span,
    current: emptyTotals(),
    previous: emptyTotals(),
    daily: Array.from({ length: span }, (_, index) => ({
      date: new Date(today - (span - 1 - index) * DAY_MS).toISOString().slice(0, 10),
      runs: 0,
      reviews: 0,
      costUsd: 0,
    })),
    outcomes: { passed: 0, real_bug: 0, attention: 0, crashed: 0 },
    severity: { P0: 0, P1: 0, P2: 0 },
    recent: [],
  };
  if (names.length === 0) return result;
  const dayIndex = new Map(result.daily.map((day, index) => [day.date, index]));

  const runRows = db
    .select({ run: runs, repo: repos.name })
    .from(runs)
    .innerJoin(repos, eq(runs.repoId, repos.id))
    .where(and(inArray(repos.name, names), gte(runs.startedAt, previousStart)))
    .all();
  const reviewRows = db
    .select({ review: reviews, repo: repos.name })
    .from(reviews)
    .innerJoin(repos, eq(reviews.repoId, repos.id))
    .where(and(inArray(repos.name, names), gte(reviews.createdAt, previousStart)))
    .all();
  const findingRows = db
    .select({ severity: findings.severity, createdAt: reviews.createdAt })
    .from(findings)
    .innerJoin(reviews, eq(findings.reviewId, reviews.id))
    .innerJoin(repos, eq(reviews.repoId, repos.id))
    .where(and(inArray(repos.name, names), gte(reviews.createdAt, previousStart)))
    .all();

  const tested = { current: new Set<string>(), previous: new Set<string>() };
  const reviewed = { current: new Set<string>(), previous: new Set<string>() };

  for (const { run, repo } of runRows) {
    const period = run.startedAt >= currentStart ? 'current' : 'previous';
    const totals = result[period];
    tested[period].add(`${repo}#${run.pr}`);
    totals.runs++;
    totals.calls += run.usageCalls ?? 0;
    totals.tokens += run.usageTokens ?? 0;
    totals.costUsd += run.usageCostUsd ?? 0;
    totals.realBugs += run.realBugs ?? 0;
    if (run.status === 'finished') {
      totals.criteriaPassed += run.passed ?? 0;
      totals.criteriaTotal += run.total ?? 0;
    }
    if (period !== 'current') continue;
    const day = dayIndex.get(run.startedAt.slice(0, 10));
    if (day !== undefined) {
      result.daily[day]!.runs++;
      result.daily[day]!.costUsd += run.usageCostUsd ?? 0;
    }
    if (run.status === 'crashed') result.outcomes.crashed++;
    else if (run.outcome) result.outcomes[run.outcome]++;
  }

  for (const { review, repo } of reviewRows) {
    const period = review.createdAt >= currentStart ? 'current' : 'previous';
    const totals = result[period];
    totals.calls += review.usageCalls ?? 0;
    totals.tokens += review.usageTokens ?? 0;
    totals.costUsd += review.usageCostUsd ?? 0;
    // Spend counts on its day whatever the outcome, so the chart adds up to the total.
    const day = period === 'current' ? dayIndex.get(review.createdAt.slice(0, 10)) : undefined;
    if (day !== undefined) result.daily[day]!.costUsd += review.usageCostUsd ?? 0;
    if (review.trigger === 'closed' || review.status !== 'done') continue;
    totals.reviews++;
    reviewed[period].add(`${repo}#${review.pr}`);
    if (day !== undefined) result.daily[day]!.reviews++;
  }

  for (const finding of findingRows) {
    const period = finding.createdAt >= currentStart ? 'current' : 'previous';
    result[period].findings++;
    if (period === 'current') result.severity[finding.severity]++;
  }

  for (const period of ['current', 'previous'] as const) {
    result[period].prsTested = tested[period].size;
    result[period].prsReviewed = reviewed[period].size;
  }

  const activity: OverviewActivity[] = [
    ...runRows.map(({ run, repo }) => ({
      type: 'run' as const,
      id: run.id,
      repo,
      pr: run.pr,
      status: run.status === 'finished' ? (run.outcome ?? 'finished') : run.status,
      detail:
        run.total === null || run.passed === null
          ? run.ticket
          : `${run.ticket} · ${run.passed}/${run.total} criteria passed`,
      at: run.startedAt,
    })),
    ...reviewRows
      .filter(({ review }) => review.trigger !== 'closed')
      .map(({ review, repo }) => ({
        type: 'review' as const,
        id: review.id,
        repo,
        pr: review.pr,
        status: review.status,
        detail:
          review.confidence === null
            ? `${review.trigger} trigger`
            : `merge confidence ${review.confidence}/5`,
        at: review.createdAt,
      })),
  ];
  result.recent = activity.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);
  return result;
}
