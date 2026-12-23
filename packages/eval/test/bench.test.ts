import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AskClaudeRequest, ClaudeAnswer } from '@qa/engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runBench, verdict, type BenchOptions, type FlowSummary } from '../src/bench';
import type { Entry } from '../src/dataset';
import { judgeCsv, judgeEntry } from '../src/judge';
import type { EntryResult } from '../src/run';
import { scoreRun } from '../src/score';

const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,1 +10,2 @@',
  ' const a = 1;',
  '+const b = a;',
  '',
].join('\n');

const entry: Entry = {
  id: 'greptile-calcom-1',
  repo: 'acme/widgets',
  pr: 1,
  title: 'Add b',
  description: '',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  bugs: [{ path: 'src/a.ts', start: 11, end: 11, note: 'b is never awaited', source: 's' }],
};

const found = (title: string, verified = true) => ({
  path: 'src/a.ts',
  line: 11,
  severity: 'P1',
  title,
  body: 'why',
  verified,
});
const result = (over: Partial<EntryResult> = {}): EntryResult => ({
  id: entry.id,
  status: 'ok',
  findings: [found('Dropped', false), found('Bad name'), found('Missing await')],
  calls: [],
  ms: 1,
  ...over,
});
const match = (finding: number | null) =>
  JSON.stringify({ matches: [{ bug: 0, finding, reason: 'r' }] });

describe('judgeEntry', () => {
  it('names the finding that describes the bug, seeing only what the review posted', async () => {
    const ask = vi.fn(async (_request: AskClaudeRequest) => match(2));
    expect(await judgeEntry(entry, result(), ask, 'm')).toEqual([2]);
    const { prompt } = ask.mock.calls[0]![0];
    expect(prompt).toContain('0. src/a.ts:11-11: b is never awaited');
    expect(prompt).toContain('2. src/a.ts:11: Missing await');
    expect(prompt).not.toContain('Dropped');
  });

  it('asks again when it names a finding that is not in the list', async () => {
    const ask = vi.fn(async () => match(null)).mockResolvedValueOnce(match(0));
    expect(await judgeEntry(entry, result(), ask, 'm')).toEqual([null]);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('makes no call for a review that posted nothing', async () => {
    const ask = vi.fn();
    expect(await judgeEntry(entry, result({ findings: [] }), ask, 'm')).toEqual([null]);
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('recall by the judge', () => {
  const score = (over: Partial<EntryResult>) => scoreRun([result(over)], [entry], new Map());

  it('does not count a finding on the right line about something else', () => {
    expect(score({ judged: [null] })).toMatchObject({ bugsFound: 1, byMeaning: { recall: 0 } });
    expect(score({ judged: [2] })).toMatchObject({ byMeaning: { bugsFound: 1, recall: 1 } });
  });

  it('is missing until every review was judged; a failed one counts as missed', () => {
    expect(score({}).byMeaning).toBeUndefined();
    expect(score({ status: 'failed' }).byMeaning).toEqual({ bugsFound: 0, recall: 0 });
  });

  it('can be checked by hand', () => {
    const csv = judgeCsv([result({ judged: [2] })], [entry]);
    expect(csv).toContain('src/a.ts:11-11,b is never awaited,src/a.ts:11,Missing await. why,');
  });
});

describe('verdict', () => {
  const flow = (over: Partial<FlowSummary>): FlowSummary => ({
    flow: 'review',
    scores: [],
    recall: 0.4,
    findingsPerReview: 2,
    costUsd: 0.1,
    minutes: 1,
    noise: 0,
    ...over,
  });

  it('needs a gain above the noise, and never below one bug', () => {
    expect(verdict(flow({}), flow({ recall: 0.5 }), 10)).toContain('no difference');
    expect(verdict(flow({ noise: 0.3 }), flow({ recall: 0.6 }), 10)).toContain('no difference');
    expect(verdict(flow({}), flow({ recall: 0.1 }), 10)).toBe('finds fewer bugs');
  });

  it('calls a flow better only once precision is labelled and held', () => {
    const more = { recall: 0.7 };
    expect(verdict(flow({}), flow(more), 10)).toContain('label the findings');
    const base = flow({ precision: 0.7 });
    expect(verdict(base, flow({ ...more, precision: 0.72 }), 10)).toMatch(/^better/);
    expect(verdict(base, flow({ ...more, precision: 0.5 }), 10)).toContain('precision dropped');
  });
});

describe('runBench', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'qa-bench-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const answer = async (request: AskClaudeRequest): Promise<ClaudeAnswer> => {
    const text = request.label?.startsWith('judge')
      ? match(0)
      : request.label === 'verify'
        ? JSON.stringify({ verdicts: [{ index: 0, confirmed: true, reason: 'ok' }] })
        : JSON.stringify({ summary: 's', confidence: 3, findings: [found('Missing await')] });
    const tokens = { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 };
    return { text, model: request.model, durationMs: 5, costUsd: 0.01, tokens };
  };
  const options = (ask: BenchOptions['ask']): BenchOptions => ({
    dir: path.join(dir, 'bench'),
    passes: 2,
    flows: ['review'],
    entries: [entry],
    level: 'medium',
    models: { parse: 'haiku', repair: 'sonnet' },
    runModels: { model: 'sonnet', verifyModel: 'haiku' },
    judgeModel: 'sonnet',
    fetchPr: async () => ({ diff: DIFF, dir: '/work' }),
    contextFor: vi.fn(),
    ask,
    workDir: '/work',
    log: () => {},
    sha: 'c'.repeat(40),
    date: '2026-12-24',
  });

  it('runs every pass, writes the summary, and costs nothing when run again', async () => {
    const [review] = await runBench(options(answer));
    expect(review).toMatchObject({ recall: 1, noise: 0, findingsPerReview: 1 });
    const summary = readFileSync(path.join(dir, 'bench', 'summary.md'), 'utf8');
    expect(summary).toContain('| review | 100% (±0%) | not labelled | 1.0 | $0.03 |');

    const again = vi.fn(answer);
    const labels = path.join(dir, 'bench', 'review-1.labels.csv');
    writeFileSync(labels, `${readFileSync(labels, 'utf8').trimEnd()}yes\n`);
    const [labelled] = await runBench(options(again));
    expect(again).not.toHaveBeenCalled();
    expect(labelled!.precision).toBe(1);
  });

  it('goes on after a stop without repeating finished reviews', async () => {
    let calls = 0;
    const limited = async (request: AskClaudeRequest) => {
      if (request.label?.startsWith('judge')) throw new Error('usage limit reached');
      calls++;
      return answer(request);
    };
    await expect(runBench(options(limited))).rejects.toThrow('usage limit');
    const perReview = calls;
    const rest = vi.fn(answer);
    await runBench(options(rest));
    // The first pass only lacked its judge; the second is reviewed and judged.
    expect(rest).toHaveBeenCalledTimes(1 + perReview + 1);
  });

  it('refuses to mix code versions under one name', async () => {
    await runBench(options(answer));
    await expect(runBench({ ...options(answer), sha: 'd'.repeat(40) })).rejects.toThrow(
      'Pick another --name',
    );
  });
});
