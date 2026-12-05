import { afterAll, describe, expect, it } from 'vitest';
import type { IndexInput } from '../../src/core/indexer.js';
import type { ImportEdge } from '../../src/core/types.js';
import { createIndexer, registeredIndexers } from '../../src/core/registry.js';
import { TreeSitterIndexer } from '../../src/indexers/tree-sitter/tree-sitter-indexer.js';

const indexer = new TreeSitterIndexer();

afterAll(async () => {
  await indexer.dispose();
});

/** Indexes `paths` (default: every file) of an in-memory repo. */
function input(files: Record<string, string>, paths = Object.keys(files)): IndexInput {
  return {
    repoRoot: '/repo',
    paths,
    readFile: async (path) => {
      const source = files[path];
      if (source === undefined) throw new Error(`no such file ${path}`);
      return source;
    },
  };
}

async function importsOf(files: Record<string, string>, path: string): Promise<ImportEdge[]> {
  return (await indexer.index(input(files, [path]))).imports;
}

describe('TreeSitterIndexer: references', () => {
  it('records calls, member calls, new, type references and JSX', async () => {
    const batch = await indexer.index(
      input({
        'src/view.tsx': [
          'export function View(props: Props) {',
          '  helper();',
          '  api.load();',
          '  const s = new Store();',
          '  return <div><Panel /></div>;',
          '}',
        ].join('\n'),
      }),
    );
    const refs = batch.references.map((r) => [r.span.startLine, r.kind, r.name]);
    expect(refs).toEqual(
      expect.arrayContaining([
        [2, 'call', 'helper'],
        [3, 'call', 'load'],
        [4, 'call', 'Store'],
        [1, 'type', 'Props'],
        [5, 'jsx', 'Panel'],
      ]),
    );
    const helper = batch.references.find((r) => r.name === 'helper')!;
    expect(helper).toMatchObject({
      path: 'src/view.tsx',
      span: { startLine: 2, startCol: 2, endLine: 2, endCol: 8 },
      indexer: 'tree-sitter',
      indexerVersion: '0.1.0',
      confidence: 'name-match',
    });
    expect(helper.targetSymbolId).toBeUndefined();
    // Lower-case intrinsic elements and the definition's own name are not references.
    expect(batch.references.filter((r) => r.name === 'View')).toEqual([]);
    expect(batch.references.filter((r) => r.kind === 'jsx').map((r) => r.name)).toEqual(['Panel']);
  });

  it('records type arguments but not the names that declare types', async () => {
    const batch = await indexer.index(
      input({
        'src/t.ts': [
          'interface Box<T> { value: T }',
          'type Id = string;',
          'class Repo<K> implements Store {}',
          'function load(): Promise<Box<Item>> {}',
        ].join('\n'),
      }),
    );
    expect(batch.references.map((r) => `${r.span.startLine}:${r.name}`).sort()).toEqual(
      ['1:T', '3:Store', '4:Box', '4:Item', '4:Promise'].sort(),
    );
  });

  it('sets the enclosing symbol to the innermost definition', async () => {
    const batch = await indexer.index(
      input({
        'src/a.ts': [
          'setup();',
          'class Service {',
          '  run(): void {',
          '    go();',
          '  }',
          '}',
        ].join('\n'),
      }),
    );
    const setup = batch.references.find((r) => r.name === 'setup')!;
    expect(setup.enclosingSymbolId).toBeUndefined();
    const go = batch.references.find((r) => r.name === 'go')!;
    expect(go.enclosingSymbolId).toBe('src/a.ts#method:Service.run');
  });
});

describe('TreeSitterIndexer: imports', () => {
  it('formats renamed, default, namespace and star import names', async () => {
    const files = {
      'src/a.ts': [
        "import Def, { one, two as second } from './b';",
        "import * as ns from './b';",
        "import type { T } from './b';",
        "export { three as tres } from './b';",
        "export * from './b';",
      ].join('\n'),
      'src/b.ts': 'export const one = 1;\n',
    };
    const edges = await importsOf(files, 'src/a.ts');
    expect(edges.map((e) => e.names)).toEqual([
      ['default as Def', 'one', 'two as second'],
      ['* as ns'],
      ['T'],
      ['three as tres'],
      ['*'],
    ]);
    for (const e of edges) {
      expect(e).toMatchObject({
        fromPath: 'src/a.ts',
        toPath: 'src/b.ts',
        indexer: 'tree-sitter',
        indexerVersion: '0.1.0',
        confidence: 'exact',
      });
      expect(e.toPackage).toBeUndefined();
    }
  });

  it('resolves .js specifiers to .ts files and directories to index.ts', async () => {
    const files = {
      'src/app/main.ts': [
        "import { a } from './util.js';",
        "import { b } from '../lib';",
        "import { c } from './view.jsx';",
        "import { d } from './plain.js';",
      ].join('\n'),
      'src/app/util.ts': '',
      'src/lib/index.ts': '',
      'src/app/view.tsx': '',
      'src/app/plain.js': '',
    };
    const edges = await importsOf(files, 'src/app/main.ts');
    expect(edges.map((e) => e.toPath)).toEqual([
      'src/app/util.ts',
      'src/lib/index.ts',
      'src/app/view.tsx',
      'src/app/plain.js',
    ]);
  });

  it('keeps an unresolvable relative import without toPath', async () => {
    const files = {
      'src/a.ts': ["import { x } from './missing';", "import { y } from '../../outside';"].join(
        '\n',
      ),
    };
    const edges = await importsOf(files, 'src/a.ts');
    expect(edges).toHaveLength(2);
    for (const e of edges) {
      expect(e.toPath).toBeUndefined();
      expect(e.toPackage).toBeUndefined();
    }
    expect(edges.map((e) => e.names)).toEqual([['x'], ['y']]);
  });

  it('treats bare and @/ specifiers as packages', async () => {
    const files = {
      'src/a.ts': [
        "import Link from 'next/link';",
        "import { db } from '@/lib/db';",
        "import { z } from '@scope/pkg';",
      ].join('\n'),
    };
    const edges = await importsOf(files, 'src/a.ts');
    expect(edges.map((e) => [e.toPackage, e.toPath])).toEqual([
      ['next/link', undefined],
      ['@/lib/db', undefined],
      ['@scope/pkg', undefined],
    ]);
  });
});

describe('indexer registry', () => {
  it('registers the tree-sitter indexer', () => {
    expect(registeredIndexers).toEqual(['tree-sitter']);
    expect(createIndexer('tree-sitter')).toBeInstanceOf(TreeSitterIndexer);
  });

  it('createIndexer throws for an unknown id', () => {
    expect(() => createIndexer('nope')).toThrow('unknown indexer: nope');
    expect(() => createIndexer('constructor')).toThrow('unknown indexer: constructor');
  });
});
