import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { MAX_ATTEMPTS, openDb, ReviewStore, schema, setRepoEnabled, type Db } from '../src';

const REPO = 'acme/shop';
const review = { repo: REPO, pr: 8, installationId: 7, trigger: 'label' as const };

describe('ReviewStore', () => {
  let db: Db;
  let store: ReviewStore;

  beforeEach(() => {
    db = openDb(':memory:');
    store = new ReviewStore(db);
  });

  it('queues a review and hands out the oldest one', () => {
    const first = store.add(review);
    store.add({ ...review, pr: 9 });
    expect(first).toMatchObject({ repo: REPO, pr: 8, status: 'queued', repoEnabled: false });

    const next = store.takeNext();
    expect(next).toMatchObject({ id: first.id, status: 'running', attempts: 1 });
    expect(store.takeNext()?.pr).toBe(9);
    expect(store.takeNext()).toBeUndefined();
  });

  it('lists the queued reviews, oldest first, without taking them', () => {
    const first = store.add(review);
    const second = store.add({ ...review, pr: 9 });
    const third = store.add({ ...review, pr: 10 });
    store.takeNext();
    expect(store.queued().map((r) => r.id)).toEqual([second.id, third.id]);
    expect(store.queued()[0]).toMatchObject({ repo: REPO, pr: 9, installationId: 7 });
    expect(store.get(first.id)?.status).toBe('running');
    expect(store.get(second.id)?.status).toBe('queued');
  });

  it('does not queue the same PR twice while one is waiting', () => {
    const first = store.add(review);
    expect(store.add({ ...review, trigger: 'comment' }).id).toBe(first.id);
    // A comment or label takes over a waiting push, and a push never replaces either.
    expect(store.get(first.id)?.trigger).toBe('label');
    store.add({ ...review, trigger: 'push' });
    expect(store.get(first.id)?.trigger).toBe('label');
    const pushed = store.add({ ...review, pr: 12, trigger: 'push' });
    store.add({ ...review, pr: 12, trigger: 'label' });
    expect(store.get(pushed.id)?.trigger).toBe('label');
    store.takeNext();
    // Once running, a new request queues a fresh review.
    expect(store.add(review).id).not.toBe(first.id);
  });

  it('keeps the level asked for in a comment, also on a de-duplicated request', () => {
    const asked = store.add({ ...review, trigger: 'comment', level: 'high' });
    expect(store.get(asked.id)?.requestedLevel).toBe('high');

    // A later request without a level leaves it alone; one with a level replaces it.
    expect(store.add(review).id).toBe(asked.id);
    expect(store.get(asked.id)?.requestedLevel).toBe('high');
    expect(store.add({ ...review, level: 'low' }).id).toBe(asked.id);
    expect(store.get(asked.id)?.requestedLevel).toBe('low');
  });

  it('saves the level, its source and score, or null without one', () => {
    const base = { headSha: 's', summary: '', reviewUrl: 'u', fileHashes: {}, findings: [] };
    const withLevel = store.add(review);
    store.takeNext();
    store.finish(withLevel.id, {
      ...base,
      level: { level: 'medium', source: 'auto', score: 2, reasons: ['changes code in 1 file'] },
    });
    const without = store.add({ ...review, pr: 9 });
    store.takeNext();
    store.finish(without.id, base);

    const [second, first] = store.list({ repos: [REPO] }).reviews;
    expect(first).toMatchObject({
      level: 'medium',
      levelSource: 'auto',
      autoScore: 2,
      autoReasons: ['changes code in 1 file'],
    });
    expect(second).toMatchObject({
      level: null,
      levelSource: null,
      autoScore: null,
      autoReasons: null,
    });
  });

  it('reports whether the repo is switched on', () => {
    store.add(review);
    setRepoEnabled(db, REPO, 7, true);
    expect(store.takeNext()?.repoEnabled).toBe(true);
  });

  it('saves the review, its usage and findings', () => {
    const { id } = store.add(review);
    store.takeNext();
    store.finish(id, {
      headSha: 'abc123',
      summary: '1 issue',
      reviewUrl: 'https://github.com/acme/shop/pull/8#pullrequestreview-1',
      usage: { calls: 1, tokens: 9000, costUsd: 0.04 },
      confidence: 2,
      fileHashes: { 'app.js': 'h1' },
      findings: [
        {
          path: 'app.js',
          line: 42,
          severity: 'P0',
          title: 'Delete does nothing',
          body: 'The confirm handler never removes the item.',
          suggestion: '  items = items.filter((i) => i.id !== id);',
          inline: true,
        },
      ],
    });
    expect(store.get(id)).toMatchObject({ status: 'done', headSha: 'abc123' });
    expect(store.findings(id)).toEqual([
      expect.objectContaining({ path: 'app.js', line: 42, severity: 'P0', inline: true }),
    ]);
    expect(store.findings(id)[0]!.suggestion).toContain('items.filter');
  });

  it('saves the breakdown of every model call', () => {
    const { id } = store.add(review);
    store.takeNext();
    const call = {
      step: 'review',
      label: 'review acme/shop#8 part 1',
      model: 'sonnet',
      durationMs: 5000,
      input: 12,
      output: 800,
      cacheRead: 40000,
      cacheCreation: 9000,
      turns: 6,
      costUsd: 0.05,
    };
    store.finish(id, {
      headSha: 'abc123',
      summary: '',
      reviewUrl: 'https://github.com/acme/shop/pull/8#pullrequestreview-1',
      usageDetail: [call],
      fileHashes: {},
      findings: [],
    });
    const row = db.select().from(schema.reviews).where(eq(schema.reviews.id, id)).get();
    expect(row?.usageDetail).toEqual([call]);
  });

  it("remembers the PR's latest file hashes and posted findings", () => {
    const finish = (id: number, hashes: Record<string, string>, title: string) =>
      store.finish(id, {
        headSha: 'sha',
        summary: '',
        reviewUrl: 'u',
        fileHashes: hashes,
        findings: [{ path: 'a.js', line: 3, severity: 'P1', title, body: 'b', inline: true }],
      });
    expect(store.lastFileHashes(REPO, 8)).toBeUndefined();

    const first = store.add(review);
    store.takeNext();
    finish(first.id, { 'a.js': 'old' }, 'First');
    const second = store.add(review);
    store.takeNext();
    finish(second.id, { 'a.js': 'new' }, 'Second');
    // Another PR's review does not count.
    const other = store.add({ ...review, pr: 9 });
    store.takeNext();
    finish(other.id, { 'a.js': 'other' }, 'Other');

    expect(store.lastFileHashes(REPO, 8)).toEqual({ 'a.js': 'new' });
    expect(store.postedFindings(REPO, 8).map((f) => f.title)).toEqual(['First', 'Second']);
  });

  const overview = {
    source: 'model' as const,
    summary: 'Adds a cart.',
    changes: [{ files: ['a.js'], description: 'new cart' }],
    diagram: null,
    files: { 'a.js': 'new cart' },
    open: [
      {
        path: 'a.js',
        line: 2,
        severity: 'P1' as const,
        kind: 'other',
        title: 'Bug',
        body: 'b',
        inline: true,
      },
    ],
  };
  const done = (pr: number, extra: Partial<Parameters<ReviewStore['finish']>[1]> = {}) => {
    const { id } = store.add({ ...review, pr });
    store.takeNext();
    store.finish(id, {
      headSha: `sha${id}`,
      summary: '',
      reviewUrl: 'u',
      fileHashes: {},
      findings: [],
      ...extra,
    });
    return id;
  };

  it('stores and reads back the overview and confidence reason', () => {
    const id = done(8, { overview, confidenceReason: 'one P1 open' });
    expect(store.lastOverview(REPO, 8)).toEqual(overview);
    const row = db.select().from(schema.reviews).where(eq(schema.reviews.id, id)).get();
    expect(row?.confidenceReason).toBe('one P1 open');
  });

  it('lastOverview skips reviews without one', () => {
    done(8, { overview });
    done(8);
    expect(store.lastOverview(REPO, 8)).toEqual(overview);
    expect(store.lastOverview(REPO, 9)).toBeUndefined();
  });

  it('postedFindings carries severity, body, inline and commentId', () => {
    const id = done(8, {
      findings: [
        {
          path: 'a.js',
          line: 3,
          severity: 'P0',
          title: 'T1',
          body: 'B1',
          kind: 'bug',
          inline: true,
        },
        { path: 'b.js', line: 1, severity: 'P2', title: 'T2', body: 'B2', inline: false },
      ],
    });
    store.setCommentIds(id, [{ path: 'a.js', line: 3, commentId: 99 }]);
    expect(store.postedFindings(REPO, 8)).toEqual([
      {
        path: 'a.js',
        line: 3,
        title: 'T1',
        severity: 'P0',
        kind: 'bug',
        body: 'B1',
        inline: true,
        commentId: 99,
        headSha: `sha${id}`,
      },
      {
        path: 'b.js',
        line: 1,
        title: 'T2',
        severity: 'P2',
        kind: 'other',
        body: 'B2',
        inline: false,
        headSha: `sha${id}`,
      },
    ]);
  });

  it("counts this month's review calls per repo", () => {
    const done = (repo: string, calls: number) => {
      const { id } = store.add({ ...review, repo });
      store.takeNext();
      store.finish(id, {
        headSha: 's',
        summary: '',
        reviewUrl: 'u',
        usage: { calls, tokens: 1, costUsd: 0 },
        fileHashes: {},
        findings: [],
      });
    };
    done(REPO, 2);
    done(REPO, 3);
    done('acme/other', 9);
    expect(store.callsThisMonth(REPO)).toBe(5);
    // Next month starts from zero.
    const nextMonth = new Date();
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1, 1);
    expect(store.callsThisMonth(REPO, nextMonth)).toBe(0);
  });

  it('lists reviews of the given repos, newest first, with their findings', () => {
    const first = store.add(review);
    store.takeNext();
    store.finish(first.id, {
      headSha: 'abc',
      summary: 'One bug.',
      reviewUrl: 'u',
      usage: { calls: 2, tokens: 10, costUsd: 0.03 },
      confidence: 1,
      fileHashes: {},
      findings: [{ path: 'a.js', line: 3, severity: 'P0', title: 'Bug', body: 'b', inline: true }],
    });
    store.add({ ...review, pr: 9 });
    store.add({ ...review, repo: 'someone/else' });

    const page = store.list({ repos: [REPO] });
    expect(page.total).toBe(2);
    expect(page.reviews.map((r) => r.pr)).toEqual([9, 8]);
    expect(page.reviews[1]).toMatchObject({
      confidence: 1,
      usage: { calls: 2, costUsd: 0.03 },
      findings: [{ path: 'a.js', line: 3, severity: 'P0', title: 'Bug', inline: true }],
    });
    expect(store.list({ repos: [REPO], repo: 'ACME/SHOP' }).total).toBe(2);
    expect(store.list({ repos: [REPO], repo: 'someone/else' }).total).toBe(0);
    expect(store.list({ repos: [] }).total).toBe(0);
  });

  describe('team feedback (week 16)', () => {
    const finished = (pr: number, kind: string, line: number) => {
      const { id } = store.add({ ...review, pr });
      store.takeNext();
      store.finish(id, {
        headSha: `sha-${pr}`,
        summary: '',
        reviewUrl: 'u',
        fileHashes: {},
        findings: [
          { path: 'a.js', line, severity: 'P1', title: kind, body: 'b', kind, inline: true },
        ],
      });
      return id;
    };

    const NOW = new Date('2026-12-10T12:00:00Z');
    const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
    const down = (user: string, at = daysAgo(1)) => ({ user, content: '-1' as const, at });
    const up = (user: string, at = daysAgo(1)) => ({ user, content: '+1' as const, at });
    /** A finished review with one commented finding; returns the finding's id. */
    const commented = (pr: number, kind: string) => {
      const id = finished(pr, kind, 3);
      store.setCommentIds(id, [{ path: 'a.js', line: 3, commentId: 1000 + pr }]);
      return store.feedbackTargets(REPO, { pr })[0]!.id;
    };

    it('links comments and stores who reacted, keeping the counts', () => {
      const first = finished(8, 'missing-await', 3);
      const second = finished(9, 'off-by-one', 4);
      store.setCommentIds(first, [{ path: 'a.js', line: 3, commentId: 111 }]);
      store.setCommentIds(second, [{ path: 'a.js', line: 4, commentId: 222 }]);

      const targets = store.feedbackTargets(REPO);
      expect(targets.map((t) => t.commentId)).toEqual([222, 111]);
      expect(store.feedbackTargets(REPO, { pr: 8 }).map((t) => t.commentId)).toEqual([111]);

      store.setReactions(targets[1]!.id, [down('ann'), up('bob'), down('cy')]);
      const pr8 = store.list({ repos: [REPO] }).reviews.find((r) => r.pr === 8)!;
      const [row] = pr8.findings;
      expect([row!.thumbsUp, row!.thumbsDown]).toEqual([1, 2]);
    });

    it('turns a kind off with 3 👎 from 2 people, more 👎 than 👍, in the last 90 days', () => {
      const a = commented(8, 'missing-await');
      const b = commented(9, 'missing-await');
      store.setReactions(a, [down('ann'), down('bob')]);
      store.setReactions(b, [down('ann')]);
      expect(store.suppressedKinds(REPO, NOW)).toEqual(['missing-await']);
      expect(store.suppressedKinds('someone/else', NOW)).toEqual([]);
    });

    it('keeps a kind on after one stray 👎', () => {
      store.setReactions(commented(8, 'missing-await'), [down('ann')]);
      expect(store.suppressedKinds(REPO, NOW)).toEqual([]);
    });

    it('keeps a kind on when all the 👎 come from one person', () => {
      for (const pr of [8, 9, 10]) store.setReactions(commented(pr, 'off-by-one'), [down('ann')]);
      expect(store.suppressedKinds(REPO, NOW)).toEqual([]);
    });

    it('keeps a kind on when 👍 match the 👎', () => {
      store.setReactions(commented(8, 'off-by-one'), [down('ann'), down('bob'), up('cy')]);
      store.setReactions(commented(9, 'off-by-one'), [down('dee'), up('eve'), up('fay')]);
      expect(store.suppressedKinds(REPO, NOW)).toEqual([]);
    });

    it('forgets 👎 older than 90 days', () => {
      const old = daysAgo(91);
      store.setReactions(commented(8, 'missing-await'), [down('ann', old), down('bob', old)]);
      store.setReactions(commented(9, 'missing-await'), [down('cy', old)]);
      expect(store.suppressedKinds(REPO, NOW)).toEqual([]);
    });

    it('replaces the stored reactions on each read, so a removed 👎 stops counting', () => {
      const id = commented(8, 'missing-await');
      store.setReactions(id, [down('ann'), down('bob'), down('cy')]);
      expect(store.suppressedKinds(REPO, NOW)).toEqual(['missing-await']);
      store.setReactions(id, [down('ann')]);
      expect(store.suppressedKinds(REPO, NOW)).toEqual([]);
    });

    it('never turns off "other"', () => {
      store.setReactions(commented(8, 'other'), [down('ann'), down('bob'), down('cy')]);
      expect(store.suppressedKinds(REPO, NOW)).toEqual([]);
    });

    it('records which findings were addressed, and hides closed rows from the list', () => {
      finished(8, 'missing-await', 3);
      const [found] = store.findingsAt(REPO, 8);
      expect(found).toMatchObject({ path: 'a.js', headSha: 'sha-8' });
      store.setAddressed(found!.id, true);
      store.add({ ...review, trigger: 'closed' });
      const page = store.list({ repos: [REPO] });
      expect(page.total).toBe(1);
      expect(page.reviews[0]!.findings[0]).toMatchObject({
        kind: 'missing-await',
        addressed: true,
        thumbsUp: 0,
        thumbsDown: 0,
      });
    });
  });

  it(`retries a crash until ${MAX_ATTEMPTS} attempts, then fails`, () => {
    const { id } = store.add(review);
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      store.takeNext();
      expect(store.fail(id, 'boom')).toBe('queued');
    }
    store.takeNext();
    expect(store.fail(id, 'boom')).toBe('failed');
    expect(store.get(id)).toMatchObject({ status: 'failed', error: 'boom' });
  });

  it('puts reviews left running by a stopped worker back in the queue, as a crash', () => {
    const { id } = store.add(review);
    const waiting = store.add({ ...review, pr: 9 });
    store.takeNext();
    expect(store.requeueRunning('worker restarted')).toEqual([{ id, status: 'queued' }]);
    expect(store.get(id)).toMatchObject({ status: 'queued', error: 'worker restarted' });
    expect(store.get(waiting.id)?.status).toBe('queued');

    expect(store.requeueRunning('worker restarted')).toEqual([]);
  });

  it('marks a review left running on its last try failed', () => {
    const { id } = store.add(review);
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      store.takeNext();
      store.requeueRunning('worker restarted');
    }
    expect(store.get(id)).toMatchObject({ status: 'failed', error: 'worker restarted' });
  });
});
