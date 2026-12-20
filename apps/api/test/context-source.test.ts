import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FallbackSource } from '@qa/context';
import { openDb, upsertRepo } from '@qa/db';
import { DrizzleGraphStore, IndexSource } from '@qa/graph';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readCommitFiles, reviewContextSource } from '../src/worker/context-source';

let dir: string;
let base: string;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: dir,
    encoding: 'utf8',
  }).trim();
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'qa-ctx-'));
  git('init', '-q');
  write('src/pricing.ts', 'export function totalPrice(a: number) {\n  return a;\n}\n');
  write(
    'src/cart.ts',
    "import { totalPrice } from './pricing';\nexport const c = totalPrice(1);\n",
  );
  write('node_modules/x/index.js', 'module.exports = 1;\n');
  write('dist/app.min.js', 'x');
  write('README.md', '# r\n');
  git('add', '-A', '-f');
  git('commit', '-q', '-m', 'base');
  base = git('rev-parse', 'HEAD');
  write(
    'src/pricing.ts',
    'export function totalPrice(a: number, b: number) {\n  return a + b;\n}\n',
  );
  git('commit', '-q', '-am', 'head');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('readCommitFiles', () => {
  it("reads the base commit's indexable files without touching the checkout", async () => {
    const files = await readCommitFiles(dir, base);
    expect([...files.keys()].sort()).toEqual(['src/cart.ts', 'src/pricing.ts']);
    expect(files.get('src/pricing.ts')).toContain('totalPrice(a: number)');
    expect(git('status', '--porcelain')).toBe('');
  });
});

describe('reviewContextSource', () => {
  const input = (graph?: Parameters<typeof reviewContextSource>[0]['graph']) => ({
    repoDir: dir,
    baseSha: base,
    repo: 'acme/shop',
    installationId: 1,
    changedPaths: ['src/pricing.ts'],
    log: vi.fn(),
    ...(graph && { graph }),
  });

  it('indexes the base and answers from the index when the worker has a graph', async () => {
    const db = openDb(':memory:');
    const graph = {
      store: new DrizzleGraphStore(db),
      repoId: (repo: string, id: number) => upsertRepo(db, repo, id),
    };
    const args = input(graph);
    const source = await reviewContextSource(args);
    expect(source).toBeInstanceOf(IndexSource);
    expect(args.log).toHaveBeenCalledWith(
      expect.stringMatching(/^index: full, 2 file\(s\) parsed/),
    );
    const again = input(graph);
    await reviewContextSource(again);
    expect(again.log).toHaveBeenCalledWith(
      expect.stringMatching(/^index: incremental, 0 file\(s\)/),
    );
  });

  it('uses the search-based source without a graph, or when indexing fails', async () => {
    expect(await reviewContextSource(input())).toBeInstanceOf(FallbackSource);
    const broken = input({
      store: new DrizzleGraphStore(openDb(':memory:')),
      repoId: () => {
        throw new Error('no repo');
      },
    });
    expect(await reviewContextSource(broken)).toBeInstanceOf(FallbackSource);
    expect(broken.log).toHaveBeenCalledWith('index unavailable, using search: no repo');
  });
});
