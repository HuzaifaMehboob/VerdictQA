import { describe, expect, it } from 'vitest';
import {
  enforcedFloor,
  LEVEL_PROFILES,
  parsePathRules,
  pickRequest,
  resolveLevel,
  scoreRisk,
} from '../src/level';
import type { LevelSettings, PathRule } from '../src/level';

const CONFIG = `
review:
  paths:
    - match: ["src/auth/**", "src/payments/**", "db/**"]
      level: high
      enforce: true
    - match: ["src/api/**"]
      level: medium
    - match: ["**/*.stories.tsx"]
      level: low
`;
const { rules } = parsePathRules(CONFIG);

describe('LEVEL_PROFILES', () => {
  it('holds the three profiles', () => {
    expect(LEVEL_PROFILES).toEqual({
      low: {
        model: 'parse',
        verifyModel: 'parse',
        strictness: 'low',
        maxInline: 3,
        maxCalls: 2,
        maxTurns: 8,
        context: {
          mode: 'off',
          maxTokens: 20_000,
          callersPerSymbol: 2,
          testsPerSymbol: 1,
          repoMapTokens: 0,
          historyCommits: 0,
        },
      },
      medium: {
        model: 'repair',
        verifyModel: 'parse',
        strictness: 'medium',
        maxInline: 10,
        maxCalls: 10,
        maxTurns: 16,
        context: {
          mode: 'off',
          maxTokens: 40_000,
          callersPerSymbol: 4,
          testsPerSymbol: 2,
          repoMapTokens: 1_000,
          historyCommits: 300,
        },
      },
      high: {
        model: 'repair',
        verifyModel: 'repair',
        strictness: 'high',
        maxInline: 50,
        maxCalls: 25,
        maxTurns: 30,
        context: {
          mode: 'off',
          maxTokens: 70_000,
          callersPerSymbol: 6,
          testsPerSymbol: 3,
          repoMapTokens: 1_500,
          historyCommits: 500,
        },
      },
    });
  });
});

describe('parsePathRules', () => {
  it('returns no rules for a missing file', () => {
    expect(parsePathRules(undefined)).toEqual({ rules: [] });
  });

  it('reads review.paths', () => {
    expect(rules).toHaveLength(3);
    expect(rules[0]).toEqual({
      match: ['src/auth/**', 'src/payments/**', 'db/**'],
      level: 'high',
      enforce: true,
    });
    expect(rules[1]!.enforce).toBe(false);
    expect(rules[2]!.enforce).toBe(false);
  });

  it('reports broken yaml', () => {
    expect(parsePathRules('review: [oops')).toEqual({
      rules: [],
      error: expect.stringMatching(/config\.yml/),
    });
  });

  it('reports an unknown level', () => {
    const result = parsePathRules(
      'review:\n  paths:\n    - match: ["a/**"]\n      level: extreme\n',
    );
    expect(result.rules).toEqual([]);
    expect(result.error).toMatch(/config\.yml/);
  });
});

describe('scoreRisk', () => {
  it('scores docs and tests as low', () => {
    expect(scoreRisk(['docs/a.md', 'src/x.test.ts'], [])).toEqual({
      score: -3,
      level: 'low',
      reasons: ['only docs, tests, styles or data changed'],
    });
  });

  it('scores plain code as medium', () => {
    expect(scoreRisk(['src/cart.ts'], [])).toEqual({
      score: 2,
      level: 'medium',
      reasons: ['changes code in 1 file'],
    });
  });

  it('adds a contract file', () => {
    const result = scoreRisk(['src/cart.ts', 'db/migrations/0008.sql'], []);
    expect(result.score).toBe(5);
    expect(result.level).toBe('medium');
    expect(result.reasons).toContain(
      'changes a schema, migration or config contract (`db/migrations/0008.sql`)',
    );
  });

  it('adds a high path rule', () => {
    const result = scoreRisk(['src/auth/session.ts'], rules);
    expect(result.score).toBe(7);
    expect(result.level).toBe('high');
    expect(result.reasons).toContain('touches `src/auth/session.ts` (high path rule)');
  });

  it('treats a low rule match as docs-like', () => {
    const low = [{ match: ['**/*.stories.tsx'], level: 'low' as const, enforce: false }];
    expect(scoreRisk(['src/x.stories.tsx'], low).score).toBe(-3);
  });

  it('adds a medium path rule', () => {
    const result = scoreRisk(['src/api/a.ts'], rules);
    expect(result.score).toBe(4);
    expect(result.reasons).toContain('touches `src/api/a.ts` (medium path rule)');
  });

  it('counts code files in the plural', () => {
    expect(scoreRisk(['src/a.ts', 'src/b.ts'], []).reasons).toEqual(['changes code in 2 files']);
  });

  it('keeps a contract file from counting as docs', () => {
    const result = scoreRisk(['openapi.yaml'], []);
    expect(result.score).toBe(5);
    expect(result.level).toBe('medium');
  });

  it('does not treat openapi in a source name as a contract', () => {
    const result = scoreRisk(['src/openapi-client.ts'], []);
    expect(result.score).toBe(2);
  });

  it('handles an empty list', () => {
    expect(scoreRisk([], [])).toEqual({ score: 0, level: 'low', reasons: ['nothing to review'] });
  });
});

describe('enforcedFloor', () => {
  it('returns the level of an enforced rule', () => {
    expect(enforcedFloor(['src/auth/a.ts'], rules)).toBe('high');
  });
  it('takes the highest of two enforced rules', () => {
    const two: PathRule[] = [
      { match: ['a/**'], level: 'medium', enforce: true },
      { match: ['b/**'], level: 'high', enforce: true },
    ];
    expect(enforcedFloor(['a/x.ts', 'b/y.ts'], two)).toBe('high');
  });
  it('ignores rules that are not enforced', () => {
    expect(enforcedFloor(['src/api/a.ts'], rules)).toBeUndefined();
  });
});

describe('pickRequest', () => {
  it('prefers a comment', () => {
    expect(
      pickRequest({ comment: 'low', labels: ['verdictqa:high'], description: 'VerdictQA: high' }),
    ).toMatchObject({ level: 'low', source: 'comment' });
  });
  it('prefers a label to the description', () => {
    expect(
      pickRequest({ labels: ['verdictqa:high'], description: 'VerdictQA: low' }),
    ).toMatchObject({ level: 'high', source: 'label' });
  });
  it('reads the description line', () => {
    expect(pickRequest({ labels: [], description: 'Fixes it\n  verdictqa: HIGH  \n' })).toEqual({
      level: 'high',
      source: 'description',
    });
  });
  it('needs the line to hold only the request', () => {
    expect(pickRequest({ labels: [], description: 'VerdictQA: high please' })).toBeUndefined();
    expect(pickRequest({ labels: [], description: 'VerdictQA:\nhigh' })).toBeUndefined();
  });
  it('uses the highest of two labels', () => {
    expect(pickRequest({ labels: ['verdictqa:low', 'verdictqa:high'], description: '' })).toEqual({
      level: 'high',
      source: 'label',
      note: 'two level labels, used the highest',
    });
  });
  it('returns nothing when nothing asks', () => {
    expect(pickRequest({ labels: ['bug'], description: 'hi' })).toBeUndefined();
  });
});

describe('resolveLevel', () => {
  const settings: LevelSettings = {
    maxLevel: 'medium',
    minLevel: 'low',
    autoLevel: true,
    allowPrRequests: true,
  };

  it('uses the auto level', () => {
    expect(resolveLevel({ auto: 'low', settings })).toEqual({
      level: 'low',
      source: 'auto',
      notes: [],
    });
  });
  it('caps a request at the maximum', () => {
    expect(
      resolveLevel({ request: { level: 'high', source: 'label' }, auto: 'low', settings }),
    ).toEqual({
      level: 'medium',
      source: 'label+capped',
      requested: 'high',
      notes: ['capped at the repo maximum'],
    });
  });
  it('raises to the repo minimum', () => {
    expect(
      resolveLevel({
        auto: 'low',
        settings: { ...settings, minLevel: 'medium', maxLevel: 'high' },
      }),
    ).toEqual({ level: 'medium', source: 'auto+floor', notes: ['raised to the repo minimum'] });
  });
  it('raises to an enforced floor', () => {
    expect(
      resolveLevel({ auto: 'low', floor: 'high', settings: { ...settings, maxLevel: 'high' } }),
    ).toEqual({ level: 'high', source: 'auto+floor', notes: ['raised by an enforced path rule'] });
  });
  it('lets the maximum beat the floor', () => {
    const result = resolveLevel({ auto: 'low', floor: 'high', settings });
    expect(result.level).toBe('medium');
    expect(result.source).toBe('auto+floor+capped');
  });
  it('ignores requests when they are off', () => {
    expect(
      resolveLevel({
        request: { level: 'high', source: 'label' },
        auto: 'low',
        settings: { ...settings, allowPrRequests: false },
      }),
    ).toEqual({
      level: 'low',
      source: 'auto',
      notes: ['PR requests are off in the repo settings'],
    });
  });
  it('uses the maximum when auto is off', () => {
    expect(resolveLevel({ auto: 'low', settings: { ...settings, autoLevel: false } })).toEqual({
      level: 'medium',
      source: 'repo',
      notes: [],
    });
  });
  it('records the request when it is not capped', () => {
    const result = resolveLevel({
      request: { level: 'medium', source: 'comment' },
      auto: 'low',
      settings,
    });
    expect(result).toEqual({ level: 'medium', source: 'comment', requested: 'medium', notes: [] });
  });
  it('copies the request note first', () => {
    const result = resolveLevel({
      request: { level: 'medium', source: 'label', note: 'two level labels, used the highest' },
      auto: 'low',
      settings,
    });
    expect(result.notes[0]).toBe('two level labels, used the highest');
  });
});
