import { describe, expect, it } from 'vitest';
import type { Entry } from '../src/dataset';
import type { EntryResult, EvalFinding } from '../src/run';
import { compareRuns, findingId, scoreRun, type RunScore } from '../src/score';

const entry = (over: Partial<Entry> = {}): Entry => ({
  id: 'e1',
  repo: 'acme/widgets',
  pr: 1,
  title: 't',
  description: '',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  bugs: [{ path: 'src/a.ts', start: 10, end: 12, note: 'n', source: 's' }],
  ...over,
});

const finding = (over: Partial<EvalFinding> = {}): EvalFinding => ({
  path: 'src/a.ts',
  line: 11,
  severity: 'P1',
  title: 'Bug',
  verified: true,
  ...over,
});

const tokens = (input: number) => ({ input, output: 1, cacheRead: 0, cacheCreation: 0 });

const result = (over: Partial<EntryResult> = {}): EntryResult => ({
  id: 'e1',
  status: 'ok',
  findings: [],
  calls: [],
  ms: 100,
  ...over,
});

const none = new Map<string, boolean>();

describe('scoreRun', () => {
  it('a bug counts as found when a verified finding is on its file within 5 lines of its range', () => {
    const found = (f: EvalFinding) => scoreRun([result({ findings: [f] })], [entry()], none);
    expect(found(finding({ line: 16 }))).toMatchObject({ bugsFound: 1, bugsTotal: 1, recall: 1 });
    expect(found(finding({ line: 18 }))).toMatchObject({ bugsFound: 0, recall: 0 });
    expect(found(finding({ path: 'src/b.ts' })).bugsFound).toBe(0);
    expect(found(finding({ verified: false })).bugsFound).toBe(0);
  });

  it('precision is computed from labels only', () => {
    const findings = [finding(), finding({ line: 40 }), finding({ line: 50 })];
    const labels = new Map([
      [findingId('e1', 0), true],
      [findingId('e1', 1), false],
    ]);
    const score = scoreRun([result({ findings })], [entry()], labels);
    expect(score).toMatchObject({ precision: 0.5, labelled: 2 });
    expect(scoreRun([result({ findings })], [entry()], none).precision).toBeUndefined();
  });

  it('unavailable entries are excluded from totals', () => {
    const entries = [entry(), entry({ id: 'e2' })];
    const results = [
      result({
        findings: [finding()],
        calls: [{ label: 'review', tokens: tokens(5), reads: [], ms: 1 }],
      }),
      result({ id: 'e2', status: 'unavailable', error: 'gone', ms: 0 }),
    ];
    expect(scoreRun(results, entries, none)).toMatchObject({
      entries: 1,
      unavailable: 1,
      bugsTotal: 1,
      recall: 1,
      tokens: { input: 5 },
    });
  });

  it('smoke entries are run and reported but excluded from recall, precision and every total', () => {
    const entries = [entry(), entry({ id: 'smoke-16', smoke: true })];
    const call = { label: 'review', tokens: tokens(7), turns: 3, reads: ['a', 'a'], ms: 1 };
    const results = [
      result({ calls: [call] }),
      result({
        id: 'smoke-16',
        findings: [finding()],
        calls: [call, { ...call, reads: ['a'] }],
        ms: 9_000,
      }),
    ];
    const labels = new Map([[findingId('smoke-16', 0), true]]);
    const score = scoreRun(results, entries, labels);
    expect(score).toMatchObject({
      entries: 1,
      bugsFound: 0,
      bugsTotal: 1,
      recall: 0,
      labelled: 0,
      tokens: { input: 7 },
      filesReadTwice: 0,
      medianMs: 100,
    });
    expect(score.precision).toBeUndefined();
    expect(score.smoke).toEqual([{ id: 'smoke-16', status: 'ok', bugsFound: 1, bugsTotal: 1 }]);
  });

  it('filesReadTwice counts paths read by more than one call of the same entry', () => {
    const call = (reads: string[]) => ({ label: 'r', tokens: tokens(0), reads, ms: 1 });
    const results = [
      result({ calls: [call(['a', 'b']), call(['b', 'c']), call(['b', 'a']), call(['d', 'd'])] }),
      result({ id: 'e2', calls: [call(['a'])] }),
    ];
    const score = scoreRun(results, [entry(), entry({ id: 'e2' })], none);
    expect(score.filesReadTwice).toBe(2);
  });

  it('medians are taken over ok entries', () => {
    const call = (input: number, turns: number) => ({
      label: 'r',
      tokens: tokens(input),
      turns,
      reads: [],
      ms: 1,
    });
    const results = [
      result({ ms: 100, calls: [call(10, 1), call(10, 3)] }),
      result({ id: 'e2', ms: 300, calls: [call(40, 5)] }),
      result({ id: 'e3', status: 'failed', error: 'boom', ms: 10_000, calls: [call(999, 50)] }),
    ];
    const entries = [entry(), entry({ id: 'e2' }), entry({ id: 'e3' })];
    const score = scoreRun(results, entries, none);
    expect(score.medianMs).toBe(200);
    expect(score.tokens.medianInputPerReview).toBe(30);
    expect(score.turnsPerCall).toEqual({ median: 3, p90: 5 });
    // A failed review still spent its tokens and missed its bugs.
    expect(score).toMatchObject({ entries: 3, failed: 1, bugsTotal: 3, tokens: { input: 1059 } });
  });
});

describe('compareRuns', () => {
  it('compareRuns gives the per-metric spread between two runs of the same entries', () => {
    const run = (
      recall: number,
      input: number,
      medianMs: number,
      precision?: number,
    ): RunScore => ({
      ...scoreRun([], [], none),
      recall,
      precision,
      medianMs,
      tokens: { input, cacheRead: 0, cacheCreation: 0, output: 0, medianInputPerReview: input },
    });
    const spread = compareRuns(run(0.5, 100, 2_000, 0.8), run(0.3, 160, 1_500, 0.6));
    expect(spread.recall).toBeCloseTo(0.2);
    expect(spread.precision).toBeCloseTo(0.2);
    expect(spread.tokens).toMatchObject({ input: 60, medianInputPerReview: 60 });
    expect(spread.medianMs).toBe(500);
    expect(compareRuns(run(0.5, 0, 0, 0.8), run(0.5, 0, 0)).precision).toBeUndefined();
  });
});
