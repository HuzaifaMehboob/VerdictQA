import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IndexInput } from '@qa/context';

const here = dirname(fileURLToPath(import.meta.url));
export const fixtureRoot = join(
  here,
  '..',
  '..',
  '..',
  'context',
  'test',
  'fixtures',
  'sample-repo',
);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}

export function fixturePaths(): string[] {
  return walk(fixtureRoot)
    .map((abs) => relative(fixtureRoot, abs).split(sep).join('/'))
    .sort();
}

export function fixtureInput(overrides: Record<string, string> = {}): IndexInput {
  return {
    repoRoot: fixtureRoot,
    paths: fixturePaths(),
    readFile: async (path) => {
      const override = overrides[path];
      if (override !== undefined) return override;
      return readFileSync(join(fixtureRoot, path), 'utf8');
    },
  };
}
