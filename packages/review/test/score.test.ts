import { describe, expect, it } from 'vitest';
import { openFindings, scoreConfidence } from '../src';
import type { Finding, OpenFinding, PostedFinding, StoredOpenFinding } from '../src';

const finding = (over: Partial<Finding> = {}): Finding => ({
  path: 'a.ts',
  line: 3,
  severity: 'P1',
  title: 'Bug',
  body: 'broken',
  kind: 'logic-error',
  ...over,
});
const open = (over: Partial<OpenFinding> = {}): OpenFinding => ({
  ...finding(),
  inline: false,
  earlier: false,
  ...over,
});
const none = {
  fresh: [],
  inline: [],
  repeated: [],
  previous: [],
  carryPaths: new Set<string>(),
};

describe('openFindings', () => {
  it('keeps an earlier P0 on an unchanged file open', () => {
    const previous: PostedFinding[] = [
      {
        path: 'old.ts',
        line: 9,
        title: 'Leak',
        severity: 'P0',
        kind: 'security-injection',
        body: 'x',
        inline: true,
        commentId: 77,
      },
    ];
    const result = openFindings({ ...none, previous, carryPaths: new Set(['old.ts']) });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      path: 'old.ts',
      severity: 'P0',
      earlier: true,
      commentId: 77,
      inline: true,
    });
  });

  it('drops an earlier finding on a re-reviewed file that was not reported again', () => {
    const previous: PostedFinding[] = [{ path: 'a.ts', line: 9, title: 'Leak', severity: 'P0' }];
    expect(openFindings({ ...none, previous })).toEqual([]);
  });

  it('keeps a repeated finding with its earlier comment id', () => {
    const previous: PostedFinding[] = [
      { path: 'a.ts', line: 3, title: 'Bug', severity: 'P1', inline: true, commentId: 5 },
    ];
    const result = openFindings({
      ...none,
      repeated: [finding()],
      previous,
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ earlier: true, commentId: 5, inline: true });
  });

  it('marks fresh findings inline only when placed inline, and sorts by severity', () => {
    const p2 = finding({ title: 'Nit', severity: 'P2', line: 1 });
    const p0 = finding({ title: 'Boom', severity: 'P0', line: 2 });
    const result = openFindings({ ...none, fresh: [p2, p0], inline: [p0] });
    expect(result.map((f) => [f.severity, f.inline, f.earlier])).toEqual([
      ['P0', true, false],
      ['P2', false, false],
    ]);
  });

  it('skips earlier findings without a severity', () => {
    const previous: PostedFinding[] = [{ path: 'old.ts', line: 1, title: 'x' }];
    expect(openFindings({ ...none, previous, carryPaths: new Set(['old.ts']) })).toEqual([]);
  });

  const stored = (over: Partial<StoredOpenFinding> = {}): StoredOpenFinding => ({
    path: 'old.ts',
    line: 9,
    severity: 'P0',
    kind: 'logic-error',
    title: 'Leak',
    body: 'x',
    inline: true,
    ...over,
  });

  it("carries the last review's open findings on unchanged files, with their comment id", () => {
    const previous: PostedFinding[] = [
      { path: 'old.ts', line: 9, title: 'Leak', severity: 'P0', commentId: 77 },
      // Posted once, resolved by a later review: not in the stored open set.
      { path: 'old.ts', line: 20, title: 'Fixed since', severity: 'P0', commentId: 78 },
    ];
    const result = openFindings({
      ...none,
      previous,
      stored: [stored()],
      carryPaths: new Set(['old.ts']),
    });
    expect(result).toEqual([
      {
        path: 'old.ts',
        line: 9,
        severity: 'P0',
        kind: 'logic-error',
        title: 'Leak',
        body: 'x',
        inline: true,
        commentId: 77,
        earlier: true,
      },
    ]);
  });

  it('drops stored findings on files that changed or left the PR', () => {
    const result = openFindings({
      ...none,
      stored: [stored({ path: 'a.ts' }), stored({ path: 'gone.ts' })],
      carryPaths: new Set(['b.ts']),
    });
    expect(result).toEqual([]);
  });

  it('falls back to every posted finding when nothing was stored, still only on unchanged files', () => {
    const previous: PostedFinding[] = [
      { path: 'old.ts', line: 9, title: 'Leak', severity: 'P0' },
      { path: 'gone.ts', line: 1, title: 'Gone', severity: 'P0' },
    ];
    const result = openFindings({ ...none, previous, carryPaths: new Set(['old.ts']) });
    expect(result.map((f) => f.path)).toEqual(['old.ts']);
  });

  it('leaves out carried findings of a kind the team turned off, except P0', () => {
    const result = openFindings({
      ...none,
      stored: [
        stored({ kind: 'convention', severity: 'P1', title: 'Off' }),
        stored({ kind: 'convention', line: 3, title: 'Still P0' }),
        stored({ line: 2, title: 'Other' }),
      ],
      carryPaths: new Set(['old.ts']),
      suppressedKinds: ['convention'],
    });
    expect(result.map((f) => f.title).sort()).toEqual(['Other', 'Still P0']);
  });
});

describe('scoreConfidence', () => {
  it('caps the score at 2 for an open P0 and says why', () => {
    const result = scoreConfidence(
      [{ confidence: 5 }, { confidence: 4 }],
      [open({ severity: 'P0', title: 'Boom' })],
    );
    expect(result).toEqual({ confidence: 2, reason: 'Capped by 1 open P0: Boom' });
  });

  it('caps at 3 for P1 and keeps the part reason when the part was already lower', () => {
    expect(scoreConfidence([{ confidence: 2, reason: 'x' }], [open()])).toEqual({
      confidence: 2,
      reason: 'x',
    });
    expect(scoreConfidence([{ confidence: 5 }], [open({ title: 'Bug' })])).toEqual({
      confidence: 3,
      reason: 'Capped by 1 open P1: Bug',
    });
  });

  it('raises an unexplained low score with no findings to 5', () => {
    expect(scoreConfidence([{ confidence: 3, reason: '  ' }], [])).toEqual({
      confidence: 5,
      reason: 'No problems found.',
    });
  });

  it('says no reason given for a low score with findings and no reason', () => {
    expect(scoreConfidence([{ confidence: 4 }], [open({ severity: 'P2' })])).toEqual({
      confidence: 4,
      reason: 'no reason given',
    });
  });

  it('returns undefined when no part ran', () => {
    expect(scoreConfidence([], [])).toBeUndefined();
  });
});
