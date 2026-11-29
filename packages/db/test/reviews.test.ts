import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_ATTEMPTS, openDb, ReviewStore, setRepoEnabled, type Db } from '../src';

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

  it('does not queue the same PR twice while one is waiting', () => {
    const first = store.add(review);
    expect(store.add({ ...review, trigger: 'comment' }).id).toBe(first.id);
    store.takeNext();
    // Once running, a new request queues a fresh review.
    expect(store.add(review).id).not.toBe(first.id);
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
});
