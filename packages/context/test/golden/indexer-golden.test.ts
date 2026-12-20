import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IndexBatch } from '../../src/core/types.js';
import { TreeSitterIndexer } from '../../src/indexers/tree-sitter/tree-sitter-indexer.js';
import { fixtureInput } from '../fixture.js';

interface GoldenSymbol {
  id: string;
  name: string;
  qualifiedName: string;
  kind: string;
  exported: boolean;
  startLine: number;
  endLine: number;
}
interface GoldenReference {
  path: string;
  line: number;
  name: string;
  kind: string;
}
interface GoldenImport {
  fromPath: string;
  toPath?: string;
  toPackage?: string;
  names: string[];
}

const goldenDir = dirname(fileURLToPath(import.meta.url));
const load = <T>(file: string) => JSON.parse(readFileSync(join(goldenDir, file), 'utf8')) as T[];

/** The tree-sitter indexer against the golden files (moved from the code-graph contract test). */
describe('tree-sitter indexer on the golden fixture', () => {
  const indexer = new TreeSitterIndexer();
  let batch: IndexBatch;

  beforeAll(async () => {
    batch = await indexer.index(fixtureInput());
  });
  afterAll(() => indexer.dispose());

  it('emits every golden symbol with its kind, name, export and lines', () => {
    const byId = new Map(batch.symbols.map((s) => [s.id, s]));
    for (const g of load<GoldenSymbol>('symbols.json')) {
      const s = byId.get(g.id);
      expect(s, g.id).toBeDefined();
      expect({ ...s!, startLine: s!.span.startLine, endLine: s!.span.endLine }, g.id).toMatchObject(
        {
          name: g.name,
          qualifiedName: g.qualifiedName,
          kind: g.kind,
          exported: g.exported,
          startLine: g.startLine,
          endLine: g.endLine,
        },
      );
    }
  });

  it('emits every golden reference', () => {
    const seen = new Set(
      batch.references.map((r) => `${r.path}:${r.span.startLine}:${r.name}:${r.kind}`),
    );
    for (const g of load<GoldenReference>('references.json')) {
      expect(
        seen.has(`${g.path}:${g.line}:${g.name}:${g.kind}`),
        `${g.path}:${g.line} ${g.name}`,
      ).toBe(true);
    }
  });

  it('emits every golden import edge', () => {
    const key = (i: GoldenImport) =>
      `${i.fromPath}>${i.toPath ?? i.toPackage}:${[...i.names].sort().join(',')}`;
    const seen = new Set(batch.imports.map(key));
    for (const g of load<GoldenImport>('imports.json')) expect(seen.has(key(g)), key(g)).toBe(true);
  });
});
