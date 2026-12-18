import { describe, expect, it } from 'vitest';
import { coChangeHints, renderCoChange } from '../../src/pack/co-change.js';

const repeat = <T>(n: number, item: T) => Array.from({ length: n }, () => item);

describe('coChangeHints', () => {
  it('finds a file that usually changes with a changed file but is missing from the PR', () => {
    const commits = [
      ...repeat(4, ['src/api.ts', 'src/api.test.ts']),
      ['src/api.ts', 'README.md'],
      ['src/other.ts', 'src/api.test.ts'],
    ];
    expect(coChangeHints(commits, ['src/api.ts'])).toEqual([
      { path: 'src/api.ts', partner: 'src/api.test.ts', together: 4, total: 5 },
    ]);
  });

  it('says nothing when the partner is already in the PR, or is rare', () => {
    const commits = repeat(5, ['a.ts', 'b.ts']);
    expect(coChangeHints(commits, ['a.ts', 'b.ts'])).toEqual([]);
    expect(coChangeHints(repeat(2, ['a.ts', 'b.ts']), ['a.ts'])).toEqual([]);
    expect(
      coChangeHints([...repeat(3, ['a.ts', 'b.ts']), ...repeat(5, ['a.ts', 'c.ts'])], ['a.ts']),
    ).toEqual([{ path: 'a.ts', partner: 'c.ts', together: 5, total: 8 }]);
  });

  it('ignores bulk commits and caps the hints', () => {
    const bulk = Array.from({ length: 40 }, (_, i) => `f${i}.ts`);
    expect(coChangeHints(repeat(5, ['f0.ts', ...bulk]), ['f0.ts'])).toEqual([]);
    const many = repeat(5, ['a.ts', ...Array.from({ length: 12 }, (_, i) => `p${i}.ts`)]);
    expect(coChangeHints(many, ['a.ts'], { limit: 3 })).toHaveLength(3);
  });

  it('renders one line per hint', () => {
    expect(renderCoChange([{ path: 'a.ts', partner: 'b.ts', together: 4, total: 5 }])).toBe(
      '- b.ts changed with a.ts in 4 of its last 5 commits, but is not in this PR',
    );
    expect(renderCoChange([])).toBe('');
  });
});
