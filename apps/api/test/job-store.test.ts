import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JobStore, MAX_ATTEMPTS } from '../src/jobs/job-store';

const job = (pr: number, ticket?: string) => ({
  repo: 'HuzaifaMehboob/VerdictQA',
  pr,
  sha: `sha${pr}`,
  installationId: 4242,
  ...(ticket && { ticket }),
});

describe('JobStore', () => {
  let store: JobStore;
  beforeEach(() => {
    store = new JobStore(':memory:');
  });
  afterEach(() => store.close());

  it('adds queued jobs, with or without a ticket', () => {
    const withTicket = store.add(job(1, 'PD-1'));
    const without = store.add(job(2));
    expect(withTicket).toMatchObject({ id: 1, ticket: 'PD-1', status: 'queued', attempts: 0 });
    expect(without.ticket).toBeUndefined();
  });

  it('hands out the oldest queued job first, one at a time, marking it running', () => {
    store.add(job(1, 'PD-1'));
    store.add(job(2, 'PD-2'));

    expect(store.takeNext()).toMatchObject({ id: 1, status: 'running', attempts: 1 });
    expect(store.takeNext()).toMatchObject({ id: 2, status: 'running' });
    expect(store.takeNext()).toBeUndefined();
  });

  it('records the tested URL when a job finishes', () => {
    store.add(job(1, 'PD-1'));
    store.takeNext();
    store.finish(1, 'https://preview.vercel.app');
    expect(store.get(1)).toMatchObject({ status: 'done', url: 'https://preview.vercel.app' });
  });

  it(`retries a crashed job until it has had ${MAX_ATTEMPTS} tries, then marks it failed`, () => {
    store.add(job(1, 'PD-1'));
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      expect(store.takeNext()?.attempts).toBe(attempt);
      expect(store.fail(1, 'boom')).toBe('queued');
    }
    expect(store.takeNext()?.attempts).toBe(MAX_ATTEMPTS);
    expect(store.fail(1, 'boom again')).toBe('failed');
    expect(store.get(1)).toMatchObject({ status: 'failed', error: 'boom again' });
    expect(store.takeNext()).toBeUndefined();
  });
});
