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
      findings: [
        {
          path: 'app.js',
          line: 42,
          severity: 'P0',
          title: 'Delete does nothing',
          body: 'The confirm handler never removes the item.',
          inline: true,
        },
      ],
    });
    expect(store.get(id)).toMatchObject({ status: 'done', headSha: 'abc123' });
    expect(store.findings(id)).toEqual([
      expect.objectContaining({ path: 'app.js', line: 42, severity: 'P0', inline: true }),
    ]);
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
