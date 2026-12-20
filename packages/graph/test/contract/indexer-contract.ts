import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, upsertRepo } from '@qa/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Indexer } from '@qa/context';
import { symbolId } from '@qa/context';
import type {
  Confidence,
  ImportEdge,
  IndexBatch,
  ReferenceKind,
  ReferenceRecord,
  Span,
  SymbolKind,
  SymbolRecord,
} from '@qa/context';
import { DrizzleGraphStore } from '../../src/store/drizzle-store.js';
import { fixtureInput, fixturePaths } from './fixture.js';

interface GoldenSymbol {
  id: string;
  path: string;
  name: string;
  qualifiedName: string;
  kind: SymbolKind;
  exported: boolean;
  startLine: number;
  endLine: number;
}

interface GoldenReference {
  path: string;
  line: number;
  name: string;
  kind: ReferenceKind;
  enclosingSymbolId?: string;
}

interface GoldenImport {
  fromPath: string;
  toPath?: string;
  toPackage?: string;
  names: string[];
}

// The golden files live with the indexer, in @qa/context.
const goldenDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'context',
  'test',
  'golden',
);

function load<T>(file: string): T[] {
  return JSON.parse(readFileSync(join(goldenDir, file), 'utf8')) as T[];
}

const goldenSymbols = load<GoldenSymbol>('symbols.json');
const goldenReferences = load<GoldenReference>('references.json');
const goldenImports = load<GoldenImport>('imports.json');

const CONFIDENCES: Confidence[] = ['exact', 'import-resolved', 'name-match'];
const ADDED_LATER = '\nexport function addedLater() {}\n';

function sameSet(a: string[], b: string[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
}

function spanProblems(label: string, s: Span): string[] {
  const out: string[] = [];
  if (!(s.startLine >= 1 && s.endLine >= 1)) out.push(`${label}: line below 1`);
  if (!(s.startCol >= 0 && s.endCol >= 0)) out.push(`${label}: negative column`);
  if (s.endLine < s.startLine || (s.endLine === s.startLine && s.endCol < s.startCol)) {
    out.push(`${label}: end before start`);
  }
  return out;
}

function expectNone(missing: string[], what: string): void {
  expect(missing, `${missing.length} ${what}:\n${missing.join('\n')}`).toEqual([]);
}

export function describeIndexerContract(makeIndexer: () => Indexer): void {
  let indexer: Indexer;
  let full: IndexBatch;

  const newStore = () => {
    const db = openDb(':memory:');
    return { store: new DrizzleGraphStore(db), repo: upsertRepo(db, 'o/contract', 1) };
  };

  // A fixture file that other fixture files import, so incremental/removal cases bite.
  const importedPath = goldenImports.find((i) => i.toPath !== undefined)!.toPath!;
  // A file with at least one relative import edge.
  const importer = goldenImports.find((i) => i.toPath !== undefined)!;

  const probe = makeIndexer();
  describe(`indexer contract: ${probe.id}`, () => {
    beforeAll(async () => {
      indexer = makeIndexer();
      full = await indexer.index(fixtureInput());
    });

    afterAll(async () => {
      await indexer.dispose?.();
      await probe.dispose?.();
    });

    it('emits every golden symbol', () => {
      const byId = new Map(full.symbols.map((s) => [s.id, s]));
      const missing: string[] = [];
      for (const g of goldenSymbols) {
        const s = byId.get(g.id);
        if (!s) {
          missing.push(`missing symbol ${g.id}`);
          continue;
        }
        const diffs: string[] = [];
        if (s.kind !== g.kind) diffs.push(`kind ${s.kind} != ${g.kind}`);
        if (s.name !== g.name) diffs.push(`name ${s.name} != ${g.name}`);
        if (s.qualifiedName !== g.qualifiedName) {
          diffs.push(`qualifiedName ${s.qualifiedName} != ${g.qualifiedName}`);
        }
        if (s.exported !== g.exported) diffs.push(`exported ${s.exported} != ${g.exported}`);
        if (s.span.startLine !== g.startLine) {
          diffs.push(`startLine ${s.span.startLine} != ${g.startLine}`);
        }
        if (s.span.endLine !== g.endLine) diffs.push(`endLine ${s.span.endLine} != ${g.endLine}`);
        if (diffs.length > 0) missing.push(`wrong symbol ${g.id}: ${diffs.join(', ')}`);
      }
      expectNone(missing, 'golden symbols missing or wrong');
    });

    it('emits every golden reference', () => {
      const missing: string[] = [];
      for (const g of goldenReferences) {
        const found = full.references.some(
          (r: ReferenceRecord) =>
            r.path === g.path &&
            r.span.startLine === g.line &&
            r.name === g.name &&
            r.kind === g.kind &&
            (g.enclosingSymbolId === undefined || r.enclosingSymbolId === g.enclosingSymbolId),
        );
        if (!found) {
          const enc = g.enclosingSymbolId ? ` in ${g.enclosingSymbolId}` : '';
          missing.push(`missing reference ${g.path}:${g.line} ${g.kind} ${g.name}${enc}`);
        }
      }
      expectNone(missing, 'golden references missing');
    });

    it('emits every golden import edge', () => {
      const missing: string[] = [];
      for (const g of goldenImports) {
        const found = full.imports.some(
          (e: ImportEdge) =>
            e.fromPath === g.fromPath &&
            e.toPath === g.toPath &&
            e.toPackage === g.toPackage &&
            sameSet(e.names, g.names),
        );
        if (!found) {
          missing.push(
            `missing import ${g.fromPath} -> ${g.toPath ?? g.toPackage} [${g.names.join(', ')}]`,
          );
        }
      }
      expectNone(missing, 'golden imports missing');
    });

    it('produces schema-valid rows with correct provenance', () => {
      const problems: string[] = [];
      const paths = new Set(full.files.map((f) => f.path));
      if (paths.has('README.md')) problems.push('README.md must not be in files');
      for (const f of full.files) {
        if (!/^[0-9a-f]{64}$/.test(f.contentHash)) {
          problems.push(`file ${f.path}: contentHash is not 64 lowercase hex`);
        }
      }
      const prov = (
        label: string,
        p: { indexer: string; indexerVersion: string; confidence: Confidence },
      ) => {
        if (p.indexer !== indexer.id) problems.push(`${label}: indexer ${p.indexer}`);
        if (p.indexerVersion !== indexer.version) {
          problems.push(`${label}: indexerVersion ${p.indexerVersion}`);
        }
        if (!CONFIDENCES.includes(p.confidence))
          problems.push(`${label}: confidence ${p.confidence}`);
      };
      const ids = new Set<string>();
      for (const s of full.symbols) {
        const label = `symbol ${s.id}`;
        if (ids.has(s.id)) problems.push(`${label}: duplicate id`);
        ids.add(s.id);
        if (s.id !== symbolId(s.path, s.kind, s.qualifiedName)) {
          problems.push(`${label}: id does not match symbolId()`);
        }
        if (!paths.has(s.path)) problems.push(`${label}: path not in files`);
        problems.push(...spanProblems(label, s.span));
        prov(label, s);
      }
      for (const r of full.references) {
        const label = `reference ${r.path}:${r.span.startLine} ${r.name}`;
        if (!paths.has(r.path)) problems.push(`${label}: path not in files`);
        problems.push(...spanProblems(label, r.span));
        prov(label, r);
      }
      for (const e of full.imports) {
        const label = `import ${e.fromPath} -> ${e.toPath ?? e.toPackage}`;
        if (!paths.has(e.fromPath)) problems.push(`${label}: fromPath not in files`);
        prov(label, e);
      }
      expectNone(problems, 'schema problems');
    });

    it('indexing a single path returns rows for that path only', async () => {
      const p = importedPath;
      const input = { ...fixtureInput(), paths: [p] };
      const batch = await indexer.index(input);
      const stray = [
        ...batch.files.map((f) => f.path),
        ...batch.symbols.map((s) => s.path),
        ...batch.references.map((r) => r.path),
        ...batch.imports.map((e) => e.fromPath),
      ].filter((x) => x !== p);
      expectNone(
        [...new Set(stray)].map((x) => `row for ${x}`),
        `rows outside ${p}`,
      );
      expect(
        batch.files.map((f) => f.path),
        `${p} missing from files`,
      ).toEqual([p]);
    });

    it('re-indexing one changed file leaves other files untouched', async () => {
      const { store, repo } = newStore();
      const p = importedPath;
      await store.applyBatch(repo, 'c1', full);
      const before = await store.getFileHashes(repo);
      const beforeSyms = new Map<string, SymbolRecord[]>();
      for (const path of fixturePaths()) {
        beforeSyms.set(path, await store.findSymbols(repo, { path }));
      }

      const original = readFileSync(join(fixtureInput().repoRoot, p), 'utf8');
      const input = fixtureInput({ [p]: original + ADDED_LATER });
      const partial = await indexer.index({ ...input, paths: [p] });
      await store.applyBatch(repo, 'c2', partial);

      const after = await store.getFileHashes(repo);
      const problems: string[] = [];
      for (const path of fixturePaths()) {
        if (path === p) continue;
        const now = await store.findSymbols(repo, { path });
        const key = (s: SymbolRecord) => s.id;
        if (
          JSON.stringify(now.sort((a, b) => key(a).localeCompare(key(b)))) !==
          JSON.stringify(beforeSyms.get(path)!.sort((a, b) => key(a).localeCompare(key(b))))
        ) {
          problems.push(`symbols of ${path} changed`);
        }
        if (after.get(path) !== before.get(path)) problems.push(`hash of ${path} changed`);
      }
      const added = (await store.findSymbols(repo, { path: p })).some(
        (s) => s.name === 'addedLater',
      );
      if (!added) problems.push(`addedLater not found in ${p}`);
      if (after.get(p) === before.get(p)) problems.push(`hash of ${p} did not change`);
      expectNone(problems, 'incremental problems');
    });

    it('removing a path drops its symbols, import edges and hash', async () => {
      const { store, repo } = newStore();
      const p = importer.fromPath;
      const x = importer.toPath!;
      await store.applyBatch(repo, 'c1', full);
      expect(
        (await store.findImporters(repo, x)).some((e) => e.fromPath === p),
        `precondition: full index lacks import edge ${p} -> ${x}`,
      ).toBe(true);

      await store.applyBatch(repo, 'c2', {
        files: [],
        symbols: [],
        references: [],
        imports: [],
        removedPaths: [p],
      });

      expect(await store.findSymbols(repo, { path: p })).toEqual([]);
      expect((await store.findImporters(repo, x)).filter((e) => e.fromPath === p)).toEqual([]);
      expect((await store.getFileHashes(repo)).has(p)).toBe(false);
    });
  });
}
