import { openDb, upsertRepo } from '@qa/db';
import {
  changedSymbols,
  FallbackSource,
  TreeSitterIndexer,
  type CodeSearch,
  type RepoReader,
} from '@qa/context';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IndexQueries } from '../../src/context/index-queries.js';
import { IndexSource } from '../../src/context/index-source.js';
import { indexCommit } from '../../src/index-commit.js';
import { DrizzleGraphStore } from '../../src/store/drizzle-store.js';

const base: Record<string, string> = {
  'src/pricing.ts':
    'export function totalPrice(items: number[]): number {\n  return items.length;\n}\n',
  'src/cart.ts': [
    "import { totalPrice } from './pricing';",
    '',
    'export function checkout(items: number[]) {',
    '  const total = totalPrice(items);',
    '  return total;',
    '}',
    '',
  ].join('\n'),
  'src/unrelated.ts': 'function totalPrice() {\n  return 0;\n}\ntotalPrice();\n',
  'test/pricing.test.ts': "import { totalPrice } from '../src/pricing';\ntotalPrice([1]);\n",
};
const head: Record<string, string> = {
  ...base,
  'src/pricing.ts':
    'export function totalPrice(items: number[], tax: number): number {\n  return items.length * tax;\n}\n',
};

const reader: RepoReader = {
  readFile: async (rev, path) => (rev === 'base' ? base : head)[path] ?? null,
};
const noSearch: CodeSearch = { findWord: async () => [] };
const indexer = new TreeSitterIndexer();
afterAll(() => indexer.dispose());

async function setup() {
  const db = openDb(':memory:');
  const repoId = upsertRepo(db, 'acme/shop', 1);
  const store = new DrizzleGraphStore(db);
  await indexCommit({
    store,
    repoId,
    commitSha: 'base',
    files: new Map(Object.entries(base)),
    indexer,
  });
  return { store, repoId };
}

describe('indexCommit', () => {
  it('indexes everything first, then only changed and removed files', async () => {
    const db = openDb(':memory:');
    const repoId = upsertRepo(db, 'acme/shop', 1);
    const store = new DrizzleGraphStore(db);
    const first = await indexCommit({
      store,
      repoId,
      commitSha: 'a',
      files: new Map(Object.entries(base)),
      indexer,
    });
    expect(first).toMatchObject({ mode: 'full', indexed: 4, removed: 0 });

    const next = new Map(Object.entries(head));
    next.delete('src/unrelated.ts');
    const second = await indexCommit({ store, repoId, commitSha: 'b', files: next, indexer });
    expect(second).toMatchObject({ mode: 'incremental', indexed: 1, removed: 1 });
    expect((await store.getFileHashes(repoId)).has('src/unrelated.ts')).toBe(false);

    const again = await indexCommit({ store, repoId, commitSha: 'b', files: next, indexer });
    expect(again).toMatchObject({ indexed: 0, removed: 0 });
  });
});

describe('IndexSource', () => {
  let source: IndexSource;
  let fallback: FallbackSource;

  beforeEach(async () => {
    const { store, repoId } = await setup();
    fallback = new FallbackSource({ reader, search: noSearch, indexer });
    source = new IndexSource({
      store,
      repoId,
      reader,
      head: fallback,
      changedPaths: new Set(['src/pricing.ts']),
    });
  });

  const changed = async () => {
    const file = {
      path: 'src/pricing.ts',
      status: 'modified' as const,
      touched: [{ start: 1, end: 2 }],
      size: 100,
    };
    const [symbol] = changedSymbols(
      file,
      await source.outline('base', file.path),
      await source.outline('head', file.path),
    );
    return symbol!;
  };

  it('reads base outlines from the index and head outlines from the files', async () => {
    const symbol = await changed();
    expect(symbol.changes).toEqual(['signature']);
    expect(symbol.base?.signature).toContain('items: number[]):');
  });

  it('finds callers through imports, with the enclosing function, without searching', async () => {
    const callers = await source.references(await changed(), 5);
    expect(callers.map((c) => [c.path, c.range])).toEqual([['src/cart.ts', { start: 3, end: 6 }]]);
    expect(callers[0]!.text).toContain('const total = totalPrice(items);');
  });

  it('leaves out same-named functions in files that do not import it', async () => {
    const callers = await source.references(await changed(), 5);
    expect(callers.some((c) => c.path === 'src/unrelated.ts')).toBe(false);
  });

  it('lists tests that import and use the symbol, one line each', async () => {
    const tests = await source.tests(await changed(), 3);
    expect(tests).toEqual([
      { path: 'test/pricing.test.ts', range: { start: 2, end: 2 }, text: 'totalPrice([1]);' },
    ]);
  });

  it('lists neighbors from imports both ways', async () => {
    expect(await source.neighbors('src/pricing.ts')).toEqual([
      'src/cart.ts',
      'test/pricing.test.ts',
    ]);
    expect(await source.neighbors('src/cart.ts')).toEqual(['src/pricing.ts']);
  });

  it('maps the changed file first, then its neighbors, within the budget', async () => {
    const map = await source.repoMap(['src/pricing.ts'], 500);
    expect(map.split('\n')[0]).toMatch(/^src\/pricing\.ts: function totalPrice/);
    expect(map).toContain('src/cart.ts: function checkout');
    expect(await source.repoMap(['src/pricing.ts'], 5)).toBe('');
  });

  it('asks the head source when the index knows no uses', async () => {
    const spy = vi.spyOn(fallback, 'references');
    const symbol = { ...(await changed()), name: 'nothingUsesThis' };
    await source.references(symbol, 2);
    expect(spy).toHaveBeenCalled();
  });
});

describe('IndexQueries', () => {
  let queries: IndexQueries;

  beforeEach(async () => {
    const { store, repoId } = await setup();
    const fallback = new FallbackSource({ reader, search: noSearch, indexer });
    const changedPaths = new Set(['src/pricing.ts']);
    const source = new IndexSource({ store, repoId, reader, head: fallback, changedPaths });
    queries = new IndexQueries({ store, repoId, source, changedPaths });
  });

  it('defines a changed symbol from its head version and an unchanged one from the index', async () => {
    const [pricing] = await queries.definition('totalPrice', 'src/pricing.ts');
    expect(pricing!.text).toContain('tax: number');
    const [cart] = await queries.definition('checkout');
    expect(cart).toMatchObject({ path: 'src/cart.ts', range: { start: 3, end: 6 } });
  });

  it('answers references, tests, outlines and the base version', async () => {
    expect((await queries.references('totalPrice', 'src/pricing.ts')).map((s) => s.path)).toEqual([
      'src/cart.ts',
    ]);
    expect((await queries.tests('totalPrice', 'src/pricing.ts')).map((s) => s.path)).toEqual([
      'test/pricing.test.ts',
    ]);
    expect(await queries.outline('src/pricing.ts')).toEqual([
      'function totalPrice (lines 1-3): function totalPrice(items: number[], tax: number): number',
    ]);
    expect((await queries.base('src/pricing.ts', 1, 1))?.text).toBe(
      'export function totalPrice(items: number[]): number {',
    );
    expect(await queries.references('nothingNamedThis')).toEqual([]);
  });
});
