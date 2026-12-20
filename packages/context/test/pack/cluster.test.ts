import { describe, expect, it } from 'vitest';
import { clusterFiles } from '../../src/pack/cluster.js';

const f = (path: string, size = 10) => ({ path, size });

describe('clusterFiles', () => {
  it('keeps files that import each other in one cluster, even when they are far apart in order', () => {
    const files = [f('a.ts'), f('b.ts'), f('c.ts'), f('d.ts')];
    const clusters = clusterFiles(files, [{ from: 'd.ts', to: 'a.ts' }], 20);
    expect(clusters.map((c) => [c.paths, c.reason])).toEqual([
      [['a.ts', 'd.ts'], 'linked'],
      [['b.ts', 'c.ts'], 'single'],
    ]);
  });

  it('packs unlinked files up to the limit, in order', () => {
    const clusters = clusterFiles([f('a', 6), f('b', 6), f('c', 6)], [], 12);
    expect(clusters.map((c) => c.paths)).toEqual([['a', 'b'], ['c']]);
  });

  it('splits a linked group that is too big, and gives an oversize file its own cluster', () => {
    const files = [f('a', 8), f('b', 8), f('big', 50), f('c', 8)];
    const links = [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'big' },
      { from: 'big', to: 'c' },
    ];
    const clusters = clusterFiles(files, links, 16);
    expect(clusters.map((c) => [c.paths, c.reason])).toEqual([
      [['a', 'b'], 'linked'],
      [['big'], 'oversize'],
      [['c'], 'linked'],
    ]);
  });

  it('gives the same ids for the same files and ignores links to unchanged files', () => {
    const files = [f('b.ts'), f('a.ts')];
    const once = clusterFiles(files, [{ from: 'a.ts', to: 'lib/unchanged.ts' }], 100);
    expect(once).toEqual(clusterFiles(files, [], 100));
    expect(once[0]!.id).toBe('a.ts|b.ts');
  });
});
