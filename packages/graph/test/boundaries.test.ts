import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}

describe('package boundaries', () => {
  it('only src/indexers/tree-sitter/ mentions web-tree-sitter', () => {
    const offenders = walk(srcRoot)
      .map((abs) => relative(srcRoot, abs).split(sep).join('/'))
      .filter((rel) => !rel.startsWith('indexers/tree-sitter/'))
      .filter((rel) => readFileSync(join(srcRoot, rel), 'utf8').includes('web-tree-sitter'));
    expect(offenders).toEqual([]);
  });
});
