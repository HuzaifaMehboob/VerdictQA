import { describe, expect, it } from 'vitest';
import { TreeSitterIndexer } from '../../src/indexers/tree-sitter/tree-sitter-indexer.js';
import { buildReviewContext } from '../../src/pack/build-context.js';
import { FallbackSource } from '../../src/pack/fallback-source.js';
import type { ChangedFile } from '../../src/pack/types.js';
import { memoryRepo } from './helpers.js';

const base = {
  'src/pricing.ts':
    'export function totalPrice(items: number[]): number {\n  return items.reduce((a, b) => a + b, 0);\n}\n',
  'src/cart.ts':
    "import { totalPrice } from './pricing';\n\nexport function checkout(items: number[]) {\n  const total = totalPrice(items);\n  return total;\n}\n",
  'src/other.ts': 'export const other = 1;\n',
  'test/pricing.test.ts': "import { totalPrice } from '../src/pricing';\ntotalPrice([1, 2]);\n",
};
const head = {
  ...base,
  'src/pricing.ts':
    'export interface PriceOptions {\n  tax: number;\n}\n\nexport function totalPrice(items: number[], options: PriceOptions): number {\n  return items.reduce((a, b) => a + b, 0) * (1 + options.tax);\n}\n',
  'src/other.ts': 'export const other = 2;\n',
};

const files: ChangedFile[] = [
  { path: 'src/pricing.ts', status: 'modified', touched: [{ start: 1, end: 6 }], size: 300 },
  { path: 'src/other.ts', status: 'modified', touched: [{ start: 1, end: 1 }], size: 100 },
];
const limits = { maxTokens: 4000, maxClusterSize: 10_000, callersPerSymbol: 3, testsPerSymbol: 2 };

describe('buildReviewContext with the fallback source', () => {
  it('packs the changed signature, its caller with the enclosing function, its type and its test', async () => {
    const { reader, search } = memoryRepo(base, head);
    const source = new FallbackSource({ reader, search, indexer: new TreeSitterIndexer() });
    const { clusters, report } = await buildReviewContext({ files, source, limits });

    expect(clusters).toHaveLength(1);
    const text = clusters[0]!.rendered;
    expect(text).toContain('src/pricing.ts#function:totalPrice: signature');
    expect(text).toContain('base: function totalPrice(items: number[]): number');
    expect(text).not.toContain('src/other.ts#variable:other: signature');
    expect(text).toContain('--- src/cart.ts:3-6 (uses src/pricing.ts#function:totalPrice)');
    expect(text).toContain('const total = totalPrice(items);');
    expect(text).toContain('<related_types>');
    expect(text).toContain('test/pricing.test.ts:2');
    expect(report.warnings).toEqual([]);
    expect(report.changedSymbols).toBeGreaterThanOrEqual(2);
  });

  it('packs nothing beyond the diff when the budget is used up, and never throws', async () => {
    const { reader, search } = memoryRepo(base, head);
    const source = new FallbackSource({ reader, search, indexer: new TreeSitterIndexer() });
    const { clusters } = await buildReviewContext({
      files,
      source,
      limits: { ...limits, maxTokens: 10 },
    });
    expect(clusters[0]!.rendered).toBe('');
    expect(clusters[0]!.packed.dropped.length).toBeGreaterThan(0);

    const broken = {
      ...source,
      outline: async () => {
        throw new Error('parser down');
      },
    };
    const result = await buildReviewContext({
      files,
      source: broken as unknown as FallbackSource,
      limits,
    });
    expect(result.report.warnings[0]).toContain('parser down');
  });

  it('skips generic names instead of searching for them', async () => {
    const { reader } = memoryRepo(base, head);
    let searched = 0;
    const search = { findWord: async () => (searched++, []) };
    const source = new FallbackSource({ reader, search, indexer: new TreeSitterIndexer() });
    const symbol = {
      key: 'k',
      path: 'src/x.ts',
      name: 'render',
      qualifiedName: 'render',
      kind: 'function' as const,
      changes: ['body' as const],
    };
    expect(await source.references(symbol, 3)).toEqual([]);
    expect(searched).toBe(0);
  });

  it('links changed files that share an unchanged neighbor', async () => {
    const { reader, search } = memoryRepo(base, head);
    const fallback = new FallbackSource({ reader, search, indexer: new TreeSitterIndexer() });
    const neighbors: Record<string, string[]> = {
      'src/pricing.ts': ['src/shared.ts', 'src/hub.ts'],
      'src/other.ts': ['src/shared.ts', 'src/hub.ts'],
    };
    const source = Object.assign(Object.create(fallback) as FallbackSource, {
      neighbors: async (path: string) => neighbors[path] ?? [],
      repoMap: async () => 'src/pricing.ts: totalPrice',
    });
    const small = { ...limits, repoMapTokens: 100 };
    const { clusters, repoMap, report } = await buildReviewContext({
      files,
      source,
      limits: small,
    });
    expect(clusters.map((c) => [c.cluster.paths, c.cluster.reason])).toEqual([
      [['src/pricing.ts', 'src/other.ts'], 'linked'],
    ]);
    expect(report.sharedLinks).toBe(2);
    expect(repoMap).toBe('src/pricing.ts: totalPrice');

    const without = await buildReviewContext({ files, source: fallback, limits: small });
    expect(without.clusters.map((c) => c.cluster.reason)).toEqual(['single']);
    expect(without.report.sharedLinks).toBe(0);
    expect(without.repoMap).toBe('');
  });
});
