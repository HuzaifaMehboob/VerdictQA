import { openDb, upsertRepo, type Db } from '@qa/db';
import { beforeEach, describe, expect, it } from 'vitest';
import type {
  ImportEdge,
  IndexBatch,
  ReferenceRecord,
  SymbolRecord,
} from '../../src/core/types.js';
import { DrizzleGraphStore } from '../../src/store/drizzle-store.js';

const prov = { indexer: 'tree-sitter', indexerVersion: '1', confidence: 'exact' } as const;
const span = { startLine: 1, startCol: 0, endLine: 2, endCol: 1 };

function sym(path: string, name: string, extra: Partial<SymbolRecord> = {}): SymbolRecord {
  return {
    id: `${path}#function:${name}`,
    path,
    name,
    qualifiedName: name,
    kind: 'function',
    exported: true,
    span,
    ...prov,
    ...extra,
  };
}

function ref(path: string, name: string, extra: Partial<ReferenceRecord> = {}): ReferenceRecord {
  return { path, span, name, kind: 'call', ...prov, ...extra };
}

function imp(fromPath: string, toPath: string, extra: Partial<ImportEdge> = {}): ImportEdge {
  return { fromPath, toPath, names: ['x'], ...prov, ...extra };
}

function batch(path: string, parts: Partial<IndexBatch> = {}, hash = 'h1'): IndexBatch {
  return {
    files: [{ path, language: 'typescript', contentHash: hash }],
    symbols: [],
    references: [],
    imports: [],
    removedPaths: [],
    ...parts,
  };
}

function count(db: Db, table: string, repoId?: number): number {
  const where = repoId === undefined ? '' : ` WHERE repo_id = ${repoId}`;
  const row = db.$client.prepare(`SELECT count(*) AS n FROM ${table}${where}`).get() as {
    n: number;
  };
  return row.n;
}

describe('DrizzleGraphStore', () => {
  let db: Db;
  let store: DrizzleGraphStore;
  let repo1: number;
  let repo2: number;

  beforeEach(() => {
    db = openDb(':memory:');
    store = new DrizzleGraphStore(db);
    repo1 = upsertRepo(db, 'o/one', 1);
    repo2 = upsertRepo(db, 'o/two', 1);
  });

  it('round-trips a batch', async () => {
    const symbols = [sym('a.ts', 'one', { signature: 'one(): void' }), sym('a.ts', 'two')];
    const references = [
      ref('a.ts', 'two', { targetSymbolId: symbols[1]!.id, enclosingSymbolId: symbols[0]!.id }),
      ref('a.ts', 'ext', { kind: 'type' }),
    ];
    const { toPath: _unused, ...pkg } = imp('a.ts', 'x');
    const imports: ImportEdge[] = [imp('a.ts', 'b.ts'), { ...pkg, toPackage: 'react' }];
    await store.applyBatch(repo1, 'sha1', batch('a.ts', { symbols, references, imports }));

    const found = await store.findSymbols(repo1, { path: 'a.ts' });
    expect(found).toHaveLength(2);
    expect(found).toEqual(expect.arrayContaining(symbols));
    expect(await store.findSymbols(repo1, { id: symbols[1]!.id })).toEqual([symbols[1]]);

    expect(await store.findReferences(repo1, [symbols[1]!.id])).toEqual([references[0]]);
    expect(await store.findImporters(repo1, 'b.ts')).toEqual([imports[0]]);
    expect(await store.getFileHashes(repo1)).toEqual(new Map([['a.ts', 'h1']]));
    expect(await store.findReferences(repo1, [])).toEqual([]);
  });

  it("replaces a file's rows when it is re-indexed", async () => {
    await store.applyBatch(repo1, 's1', {
      ...batch('a.ts', { symbols: [sym('a.ts', 'a1'), sym('a.ts', 'a2')] }),
      files: [
        { path: 'a.ts', language: 'typescript', contentHash: 'h1' },
        { path: 'b.ts', language: 'typescript', contentHash: 'hb' },
      ],
      symbols: [sym('a.ts', 'a1'), sym('a.ts', 'a2'), sym('b.ts', 'b1')],
    });
    await store.applyBatch(repo1, 's2', batch('a.ts', { symbols: [sym('a.ts', 'a3')] }, 'h2'));
    const a = await store.findSymbols(repo1, { path: 'a.ts' });
    expect(a.map((s) => s.name)).toEqual(['a3']);
    expect((await store.findSymbols(repo1, { path: 'b.ts' })).map((s) => s.name)).toEqual(['b1']);
    expect((await store.getFileHashes(repo1)).get('a.ts')).toBe('h2');
  });

  it('is idempotent', async () => {
    const b = batch('a.ts', {
      symbols: [sym('a.ts', 'a1')],
      references: [ref('a.ts', 'x')],
      imports: [imp('a.ts', 'b.ts')],
    });
    await store.applyBatch(repo1, 's', b);
    const before = ['graph_files', 'graph_symbols', 'graph_refs', 'graph_imports'].map((t) =>
      count(db, t),
    );
    await store.applyBatch(repo1, 's', b);
    const after = ['graph_files', 'graph_symbols', 'graph_refs', 'graph_imports'].map((t) =>
      count(db, t),
    );
    expect(after).toEqual(before);
    expect(before).toEqual([1, 1, 1, 1]);
  });

  it('removes a file', async () => {
    await store.applyBatch(
      repo1,
      's',
      batch('a.ts', {
        symbols: [sym('a.ts', 'a1')],
        references: [ref('a.ts', 'x')],
        imports: [imp('a.ts', 'b.ts')],
      }),
    );
    await store.applyBatch(repo1, 's2', {
      files: [],
      symbols: [],
      references: [],
      imports: [],
      removedPaths: ['a.ts'],
    });
    expect(await store.findSymbols(repo1, { path: 'a.ts' })).toEqual([]);
    expect(await store.findImporters(repo1, 'b.ts')).toEqual([]);
    expect(count(db, 'graph_refs')).toBe(0);
    expect((await store.getFileHashes(repo1)).has('a.ts')).toBe(false);
  });

  it('rejects rows for files not in the batch', async () => {
    await store.applyBatch(repo1, 's', batch('a.ts', { symbols: [sym('a.ts', 'a1')] }));
    await expect(
      store.applyBatch(repo1, 's2', batch('b.ts', { symbols: [sym('c.ts', 'c1')] })),
    ).rejects.toThrow();
    await expect(
      store.applyBatch(repo1, 's2', batch('b.ts', { references: [ref('c.ts', 'c')] })),
    ).rejects.toThrow();
    await expect(
      store.applyBatch(repo1, 's2', batch('b.ts', { imports: [imp('c.ts', 'd.ts')] })),
    ).rejects.toThrow();
    expect(count(db, 'graph_symbols')).toBe(1);
    expect(count(db, 'graph_files')).toBe(1);
  });

  it('rejects non-normalized paths and writes nothing', async () => {
    for (const bad of ['./a.ts', '/a.ts', 'x\\a.ts', '../a.ts', 'x/../a.ts']) {
      await expect(store.applyBatch(repo1, 's', batch(bad))).rejects.toThrow();
      await expect(
        store.applyBatch(repo1, 's', batch('ok.ts', { removedPaths: [bad] })),
      ).rejects.toThrow();
      await expect(
        store.applyBatch(repo1, 's', batch('ok.ts', { symbols: [sym(bad, 'x')] })),
      ).rejects.toThrow();
    }
    expect(count(db, 'graph_files')).toBe(0);
    expect(count(db, 'graph_symbols')).toBe(0);
  });

  it('rejects a path both written and removed', async () => {
    await store.applyBatch(repo1, 's', batch('a.ts', { symbols: [sym('a.ts', 'a1')] }));
    await expect(
      store.applyBatch(repo1, 's2', batch('a.ts', { symbols: [], removedPaths: ['a.ts'] })),
    ).rejects.toThrow();
    expect((await store.findSymbols(repo1, { path: 'a.ts' })).map((s) => s.name)).toEqual(['a1']);
  });

  it('keeps repos apart', async () => {
    await store.applyBatch(repo1, 's', batch('a.ts', { symbols: [sym('a.ts', 'one')] }));
    await store.applyBatch(repo2, 's', batch('a.ts', { symbols: [sym('a.ts', 'two')] }, 'h9'));
    expect((await store.findSymbols(repo1, { path: 'a.ts' })).map((s) => s.name)).toEqual(['one']);
    expect((await store.findSymbols(repo2, { path: 'a.ts' })).map((s) => s.name)).toEqual(['two']);
    expect((await store.getFileHashes(repo1)).get('a.ts')).toBe('h1');
    expect((await store.getFileHashes(repo2)).get('a.ts')).toBe('h9');
  });

  it('deletes the graph with its repo', async () => {
    await store.applyBatch(
      repo1,
      's',
      batch('a.ts', {
        symbols: [sym('a.ts', 'a1')],
        references: [ref('a.ts', 'x')],
        imports: [imp('a.ts', 'b.ts')],
      }),
    );
    await store.replaceRoutes(repo1, [{ path: 'a.ts', route: '/', via: 'page' }]);
    db.$client.prepare('DELETE FROM repos WHERE id = ?').run(repo1);
    for (const t of [
      'graph_files',
      'graph_symbols',
      'graph_refs',
      'graph_imports',
      'graph_routes',
    ]) {
      expect(count(db, t)).toBe(0);
    }
  });

  it('writes 5,000 references in one batch', async () => {
    const target = sym('a.ts', 'target');
    const references = Array.from({ length: 5000 }, (_, i) =>
      ref('a.ts', 'target', { targetSymbolId: target.id, span: { ...span, startLine: i + 1 } }),
    );
    await store.applyBatch(repo1, 's', batch('a.ts', { symbols: [target], references }));
    expect(await store.findReferences(repo1, [target.id])).toHaveLength(5000);
  });

  it('findSymbols with no filter throws', async () => {
    await expect(store.findSymbols(repo1, {})).rejects.toThrow(
      'findSymbols needs name, path or id',
    );
  });

  it('replaces routes', async () => {
    await store.replaceRoutes(repo1, [
      { path: 'a.tsx', route: '/a', via: 'page' },
      { path: 'b.tsx', route: '/a', via: 'component' },
    ]);
    await store.replaceRoutes(repo1, [{ path: 'c.tsx', route: '/c', via: 'layout' }]);
    expect(await store.routesFor(repo1, ['a.tsx', 'c.tsx'])).toEqual([
      { path: 'c.tsx', route: '/c', via: 'layout' },
    ]);
    expect(await store.routesFor(repo1, [])).toEqual([]);
  });
});
