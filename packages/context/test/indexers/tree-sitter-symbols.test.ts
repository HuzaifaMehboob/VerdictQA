import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type { IndexInput } from '../../src/core/indexer.js';
import type { IndexBatch, SymbolRecord } from '../../src/core/types.js';
import { TreeSitterIndexer } from '../../src/indexers/tree-sitter/tree-sitter-indexer.js';

const indexer = new TreeSitterIndexer();

afterAll(async () => {
  await indexer.dispose();
});

function input(files: Record<string, string>): IndexInput {
  return {
    repoRoot: '/repo',
    paths: Object.keys(files),
    readFile: async (path) => {
      const source = files[path];
      if (source === undefined) throw new Error(`no such file ${path}`);
      return source;
    },
  };
}

async function indexOne(path: string, source: string): Promise<IndexBatch> {
  return indexer.index(input({ [path]: source }));
}

function byId(batch: IndexBatch, id: string): SymbolRecord {
  const s = batch.symbols.find((x) => x.id === id);
  if (!s) throw new Error(`missing ${id}; have ${batch.symbols.map((x) => x.id).join(', ')}`);
  return s;
}

describe('TreeSitterIndexer: files and symbols', () => {
  it('has id, version and supported languages', () => {
    expect(indexer.id).toBe('tree-sitter');
    expect(indexer.version).toBe('0.1.0');
    expect(indexer.supports('typescript')).toBe(true);
    expect(indexer.supports('javascript')).toBe(true);
    expect(indexer.supports('python')).toBe(false);
  });

  it('finds a class method with its qualified name and 1-based span', async () => {
    const batch = await indexOne(
      'src/service.ts',
      [
        'export class Service {',
        '  cancel(id: string): void {',
        '    console.log(id);',
        '  }',
        '}',
      ].join('\n'),
    );
    const cls = byId(batch, 'src/service.ts#class:Service');
    expect(cls.exported).toBe(true);
    expect(cls.span).toEqual({ startLine: 1, startCol: 7, endLine: 5, endCol: 1 });
    const m = byId(batch, 'src/service.ts#method:Service.cancel');
    expect(m).toMatchObject({
      path: 'src/service.ts',
      name: 'cancel',
      qualifiedName: 'Service.cancel',
      kind: 'method',
      exported: false,
      signature: 'cancel(id: string): void',
      indexer: 'tree-sitter',
      indexerVersion: '0.1.0',
      confidence: 'exact',
    });
    expect(m.span).toEqual({ startLine: 2, startCol: 2, endLine: 4, endCol: 3 });
    expect(batch.references.map((r) => [r.kind, r.name])).toEqual([['call', 'log']]);
    expect(batch.imports).toEqual([]);
    expect(batch.removedPaths).toEqual([]);
  });

  it('marks export declarations, export default and local export clauses as exported', async () => {
    const batch = await indexOne(
      'lib/a.ts',
      [
        'export function declared() {}',
        'export default function main() {}',
        'function local() {}',
        'function renamed() {}',
        'const settings = { a: 1 };',
        'const hidden = 2;',
        'function outer() {',
        '  function inner() {}',
        '}',
        'export { local, renamed as other };',
        'export default settings;',
      ].join('\n'),
    );
    const exported = (id: string) => byId(batch, `lib/a.ts#${id}`).exported;
    expect(exported('function:declared')).toBe(true);
    expect(exported('function:main')).toBe(true);
    expect(exported('function:local')).toBe(true);
    expect(exported('function:renamed')).toBe(true);
    expect(exported('variable:settings')).toBe(true);
    expect(exported('variable:hidden')).toBe(false);
    expect(exported('function:outer')).toBe(false);
    expect(exported('function:outer.inner')).toBe(false);
    expect(byId(batch, 'lib/a.ts#function:declared').span.startCol).toBe(7);
  });

  it('classifies components, arrow-function consts, variables, interfaces and type aliases', async () => {
    const batch = await indexOne(
      'ui/Card.tsx',
      [
        'export type Size = "s" | "m";',
        'export interface CardProps {',
        '  size: Size;',
        '}',
        'export const LIMIT = 3;',
        'let counter = 0;',
        'export const helper = (n: number): number => n + 1;',
        'export const Card = ({ size }: CardProps) => <div>{size}</div>;',
        'export function Panel() {',
        '  const Inner = () => <span />;',
        '  const local = 1;',
        '  return <Inner />;',
        '}',
        'export class Store {}',
      ].join('\n'),
    );
    const kinds = Object.fromEntries(batch.symbols.map((s) => [s.qualifiedName, s.kind]));
    expect(kinds).toEqual({
      Size: 'type',
      CardProps: 'interface',
      LIMIT: 'variable',
      counter: 'variable',
      helper: 'function',
      Card: 'component',
      Panel: 'component',
      'Panel.Inner': 'component',
      Store: 'class',
    });
    const helper = byId(batch, 'ui/Card.tsx#function:helper');
    expect(helper.span).toMatchObject({ startLine: 7, startCol: 13, endLine: 7 });
    expect(helper.signature).toBe('helper = (n: number): number => n + 1');
    expect(byId(batch, 'ui/Card.tsx#function:helper').exported).toBe(true);

    const js = await indexOne(
      'ui/list.jsx',
      'export const List = () => null;\nconst row = () => 1;',
    );
    expect(js.symbols.map((s) => s.id).sort()).toEqual([
      'ui/list.jsx#component:List',
      'ui/list.jsx#function:row',
    ]);
    const ts = await indexOne('lib/x.ts', 'export const Factory = () => 1;');
    expect(ts.symbols.map((s) => s.id)).toEqual(['lib/x.ts#function:Factory']);
  });

  it('keeps one symbol for TypeScript overloads', async () => {
    const batch = await indexOne(
      'lib/f.ts',
      [
        'export function f(a: string): void;',
        'export function f(a: number): void;',
        'export function f(a: string | number): void {',
        '  console.log(a);',
        '}',
      ].join('\n'),
    );
    const fs = batch.symbols.filter((s) => s.id === 'lib/f.ts#function:f');
    expect(fs).toHaveLength(1);
    expect(fs[0]!.span).toMatchObject({ startLine: 3, endLine: 5 });
    expect(fs[0]!.exported).toBe(true);
  });

  it('keeps a one-line implementation over a longer one-line overload', async () => {
    const batch = await indexOne(
      'lib/g.ts',
      ['function f(a: string | number | boolean): void;', 'function f(a: any) { return a; }'].join(
        '\n',
      ),
    );
    const fs = batch.symbols.filter((s) => s.id === 'lib/g.ts#function:f');
    expect(fs).toHaveLength(1);
    expect(fs[0]!.span).toMatchObject({ startLine: 2, endLine: 2 });
  });

  it('keeps a one-line method implementation over a longer one-line method overload', async () => {
    const batch = await indexOne(
      'lib/h.ts',
      [
        'class C {',
        '  m(a: string | number | boolean): void;',
        '  m(a: any) { return a; }',
        '}',
      ].join('\n'),
    );
    const ms = batch.symbols.filter((s) => s.id === 'lib/h.ts#method:C.m');
    expect(ms).toHaveLength(1);
    expect(ms[0]!.span).toMatchObject({ startLine: 3, endLine: 3 });
  });

  it('indexes a file with a syntax error without throwing', async () => {
    const batch = await indexOne(
      'lib/broken.ts',
      [
        'function broken() {',
        '  const x = ;',
        '}',
        '',
        'export function valid(): number {',
        '  return 1;',
        '}',
      ].join('\n'),
    );
    const valid = byId(batch, 'lib/broken.ts#function:valid');
    expect(valid.span).toMatchObject({ startLine: 5, endLine: 7 });
    expect(valid.exported).toBe(true);
    expect(batch.files.map((f) => f.path)).toEqual(['lib/broken.ts']);
  });

  it('skips unsupported extensions', async () => {
    const batch = await indexer.index(
      input({ 'README.md': '# hi', 'a.py': 'def f(): pass', 'b.js': 'function b() {}' }),
    );
    expect(batch.files.map((f) => f.path)).toEqual(['b.js']);
    expect(batch.files[0]!.language).toBe('javascript');
    expect(batch.symbols.map((s) => s.id)).toEqual(['b.js#function:b']);
  });

  it('uses the right language for every supported extension', async () => {
    const exts = ['ts', 'mts', 'cts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'];
    const files = Object.fromEntries(exts.map((e) => [`m.${e}`, 'function g() {}']));
    const batch = await indexer.index(input(files));
    expect(Object.fromEntries(batch.files.map((f) => [f.path, f.language]))).toEqual({
      'm.ts': 'typescript',
      'm.mts': 'typescript',
      'm.cts': 'typescript',
      'm.tsx': 'typescript',
      'm.js': 'javascript',
      'm.jsx': 'javascript',
      'm.mjs': 'javascript',
      'm.cjs': 'javascript',
    });
    expect(batch.symbols).toHaveLength(exts.length);
  });

  it('normalizes backslash paths', async () => {
    const batch = await indexer.index({
      repoRoot: '/repo',
      paths: ['lib\\win\\a.ts'],
      readFile: async () => 'export function a() {}',
    });
    expect(batch.files.map((f) => f.path)).toEqual(['lib/win/a.ts']);
    expect(batch.symbols.map((s) => s.id)).toEqual(['lib/win/a.ts#function:a']);
  });

  it('strips a leading ./ so a file has one identity', async () => {
    const batch = await indexer.index({
      repoRoot: '/repo',
      paths: ['./a.ts', 'a.ts', 'src/../b.ts'],
      readFile: async () => 'export function a() {}',
    });
    expect(batch.files.map((f) => f.path)).toEqual(['a.ts', 'b.ts']);
    expect(batch.symbols.map((s) => s.id)).toEqual(['a.ts#function:a', 'b.ts#function:a']);
  });

  it('keeps destructured parameters in signatures', async () => {
    const batch = await indexOne(
      'src/card.tsx',
      [
        'export const Card = ({ booking }: Props) => {',
        '  return null;',
        '};',
        'export function f({ a }: { a: string }) {',
        '  return a;',
        '}',
        'class K extends Base<{ x: 1 }> {',
        '  m({ y }: Y) {}',
        '}',
      ].join('\n'),
    );
    expect(byId(batch, 'src/card.tsx#component:Card').signature).toBe(
      'Card = ({ booking }: Props) =>',
    );
    expect(byId(batch, 'src/card.tsx#function:f').signature).toBe(
      'function f({ a }: { a: string })',
    );
    expect(byId(batch, 'src/card.tsx#class:K').signature).toBe('class K extends Base<{ x: 1 }>');
    expect(byId(batch, 'src/card.tsx#method:K.m').signature).toBe('m({ y }: Y)');
  });

  it('strips a BOM', async () => {
    const source = '\uFEFFexport function bom() {}';
    const batch = await indexOne('bom.ts', source);
    expect(byId(batch, 'bom.ts#function:bom').span).toMatchObject({ startLine: 1, startCol: 7 });
    expect(batch.files[0]!.contentHash).toBe(createHash('sha256').update(source).digest('hex'));
  });

  it('indexes an empty file', async () => {
    const batch = await indexOne('empty.ts', '');
    expect(batch.files).toEqual([
      {
        path: 'empty.ts',
        language: 'typescript',
        contentHash: createHash('sha256').update('').digest('hex'),
      },
    ]);
    expect(batch.symbols).toEqual([]);
  });
});
