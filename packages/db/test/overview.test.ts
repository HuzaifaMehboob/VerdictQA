import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { openDb, overview, ReviewStore, RunStore, schema, type Db } from '../src';

const NOW = new Date('2026-11-30T12:00:00Z');
const run = { installationId: 7, ticket: 'PD-2', sha: 'abc', url: 'https://preview.example' };

describe('overview', () => {
  let db: Db;
  let runs: RunStore;
  let reviews: ReviewStore;

  /** Creates rows as if it were `iso`. */
  const at = <T>(iso: string, make: () => T): T => {
    vi.setSystemTime(new Date(iso));
    return make();
  };
  const finishedRun = (iso: string, repo: string, pr: number, pass: boolean) =>
    at(iso, () => {
      const id = runs.start({ ...run, repo, pr });
      runs.finish(id, {
        engineRunId: 'e',
        usage: { calls: 1, tokens: 100, costUsd: 0.01 },
        results: [
          { text: 'a', status: 'pass', durationMs: 1, artifacts: [] },
          pass
            ? { text: 'b', status: 'pass', durationMs: 1, artifacts: [] }
            : { text: 'b', status: 'fail', verdict: 'real_bug', durationMs: 1, artifacts: [] },
        ],
      });
      return id;
    });
  const doneReview = (
    iso: string,
    repo: string,
    pr: number,
    trigger: 'label' | 'closed' = 'label',
  ) =>
    at(iso, () => {
      reviews.add({ repo, pr, installationId: 7, trigger });
      const next = reviews.takeNext()!;
      reviews.finish(next.id, {
        headSha: 'abc',
        summary: 's',
        reviewUrl: 'u',
        usage: { calls: 2, tokens: 1000, costUsd: 0.02 },
        confidence: 3,
        fileHashes: {},
        findings: [
          { path: 'a.ts', line: 1, severity: 'P0', title: 't', body: 'b', inline: true },
          { path: 'a.ts', line: 2, severity: 'P2', title: 't', body: 'b', inline: false },
        ],
      });
      // created_at comes from SQLite's clock, which fake timers don't move.
      db.update(schema.reviews).set({ createdAt: iso }).where(eq(schema.reviews.id, next.id)).run();
      return next.id;
    });

  beforeEach(() => {
    vi.useFakeTimers();
    db = openDb(':memory:');
    runs = new RunStore(db);
    reviews = new ReviewStore(db);
  });
  afterEach(() => vi.useRealTimers());

  it('sums the last N days, compares with the N before, and ignores other repos', () => {
    finishedRun('2026-11-30T09:00:00Z', 'acme/shop', 8, false);
    finishedRun('2026-11-29T09:00:00Z', 'acme/shop', 8, true);
    finishedRun('2026-11-20T09:00:00Z', 'acme/shop', 9, true); // previous 7 days
    finishedRun('2026-11-30T10:00:00Z', 'other/repo', 1, true); // not visible
    doneReview('2026-11-30T11:00:00Z', 'acme/shop', 8);
    doneReview('2026-11-30T11:30:00Z', 'acme/shop', 8, 'closed'); // feedback only

    const result = overview(db, { repos: ['acme/shop'], days: 7, now: NOW });

    expect(result.current).toMatchObject({
      prsTested: 1,
      prsReviewed: 1,
      runs: 2,
      reviews: 1,
      calls: 2 + 2 + 2,
      realBugs: 1,
      findings: 4,
      criteriaPassed: 3,
      criteriaTotal: 4,
    });
    expect(result.current.costUsd).toBeCloseTo(0.06);
    expect(result.previous).toMatchObject({ prsTested: 1, runs: 1, reviews: 0 });
    expect(result.outcomes).toEqual({ passed: 1, real_bug: 1, attention: 0, crashed: 0 });
    expect(result.severity).toEqual({ P0: 2, P1: 0, P2: 2 });
  });

  it('gives one entry per day, ending today', () => {
    finishedRun('2026-11-30T09:00:00Z', 'acme/shop', 8, true);
    doneReview('2026-11-28T09:00:00Z', 'acme/shop', 8);

    const { daily } = overview(db, { repos: ['acme/shop'], days: 7, now: NOW });

    expect(daily).toHaveLength(7);
    expect(daily[0]!.date).toBe('2026-11-24');
    expect(daily.at(-1)).toMatchObject({ date: '2026-11-30', runs: 1, reviews: 0 });
    expect(daily.find((day) => day.date === '2026-11-28')).toMatchObject({ runs: 0, reviews: 1 });
  });

  it("puts every review's spend on its day, so the chart adds up to the total", () => {
    finishedRun('2026-11-30T09:00:00Z', 'acme/shop', 8, true);
    doneReview('2026-11-29T09:00:00Z', 'acme/shop', 8);
    const failed = doneReview('2026-11-28T09:00:00Z', 'acme/shop', 9);
    db.update(schema.reviews).set({ status: 'failed' }).where(eq(schema.reviews.id, failed)).run();

    const { daily, current } = overview(db, { repos: ['acme/shop'], days: 7, now: NOW });

    const charted = daily.reduce((sum, d) => sum + d.costUsd, 0);
    expect(charted).toBeCloseTo(current.costUsd);
    expect(daily.find((d) => d.date === '2026-11-28')).toMatchObject({ reviews: 0 });
    expect(current.reviews).toBe(1);
  });

  it('lists the latest runs and reviews together, newest first', () => {
    finishedRun('2026-11-29T09:00:00Z', 'acme/shop', 8, false);
    doneReview('2026-11-30T09:00:00Z', 'acme/shop', 9);

    const { recent } = overview(db, { repos: ['acme/shop'], days: 7, now: NOW });

    expect(recent).toEqual([
      expect.objectContaining({ type: 'review', pr: 9, detail: 'merge confidence 3/5' }),
      expect.objectContaining({
        type: 'run',
        pr: 8,
        status: 'real_bug',
        detail: 'PD-2 · 1/2 criteria passed',
      }),
    ]);
  });

  it('is empty without repos', () => {
    finishedRun('2026-11-30T09:00:00Z', 'acme/shop', 8, true);
    const result = overview(db, { repos: [], days: 7, now: NOW });
    expect(result.current.runs).toBe(0);
    expect(result.daily).toHaveLength(7);
    expect(result.recent).toEqual([]);
  });
});
