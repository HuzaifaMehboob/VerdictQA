import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { symbolId } from '../../src/core/types.js';
import type { ReferenceKind, SymbolKind } from '../../src/core/types.js';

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
  kind: Extract<ReferenceKind, 'call' | 'type' | 'jsx'>;
  enclosingSymbolId?: string;
}

interface GoldenImport {
  fromPath: string;
  toPath?: string;
  toPackage?: string;
  names: string[];
}

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', 'fixtures', 'sample-repo');

function load<T>(file: string): T[] {
  return JSON.parse(readFileSync(join(here, file), 'utf8')) as T[];
}

function lineOf(path: string, line: number): string | undefined {
  return readFileSync(join(root, path), 'utf8').split(/\r?\n/)[line - 1];
}

const symbols = load<GoldenSymbol>('symbols.json');
const references = load<GoldenReference>('references.json');
const imports = load<GoldenImport>('imports.json');

describe('golden symbols', () => {
  it.each(symbols.map((s) => [s.id, s] as const))('%s', (_id, s) => {
    expect(existsSync(join(root, s.path)), `${s.id}: fixture file missing`).toBe(true);
    expect(
      lineOf(s.path, s.startLine),
      `${s.id}: startLine ${s.startLine} lacks ${s.name}`,
    ).toContain(s.name);
    expect(s.endLine, `${s.id}: endLine before startLine`).toBeGreaterThanOrEqual(s.startLine);
    expect(lineOf(s.path, s.endLine), `${s.id}: endLine ${s.endLine} is past end of file`).not.toBe(
      undefined,
    );
    expect(s.id, `${s.id}: id does not match symbolId()`).toBe(
      symbolId(s.path, s.kind, s.qualifiedName),
    );
    expect(s.qualifiedName.split('.').pop(), `${s.id}: qualifiedName does not end in name`).toBe(
      s.name,
    );
  });

  it('has no duplicate ids', () => {
    const ids = symbols.map((s) => s.id);
    const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
    expect(dupes).toEqual([]);
  });
});

describe('golden references', () => {
  const ids = new Set(symbols.map((s) => s.id));

  it('has at least 15 entries', () => {
    expect(references.length).toBeGreaterThanOrEqual(15);
  });

  it.each(references.map((r) => [`${r.path}:${r.line} ${r.kind} ${r.name}`, r] as const))(
    '%s',
    (label, r) => {
      expect(existsSync(join(root, r.path)), `${label}: fixture file missing`).toBe(true);
      expect(lineOf(r.path, r.line), `${label}: line lacks ${r.name}`).toContain(r.name);
      if (r.enclosingSymbolId !== undefined) {
        expect(ids.has(r.enclosingSymbolId), `${label}: unknown enclosing symbol`).toBe(true);
      }
    },
  );
});

describe('golden imports', () => {
  it.each(imports.map((i) => [`${i.fromPath} -> ${i.toPath ?? i.toPackage}`, i] as const))(
    '%s',
    (label, i) => {
      expect(existsSync(join(root, i.fromPath)), `${label}: fromPath missing`).toBe(true);
      expect(i.toPath === undefined, `${label}: needs exactly one of toPath/toPackage`).not.toBe(
        i.toPackage === undefined,
      );
      if (i.toPath !== undefined) {
        expect(existsSync(join(root, i.toPath)), `${label}: toPath missing`).toBe(true);
      }
      expect(i.names.length, `${label}: no names`).toBeGreaterThan(0);
    },
  );
});
