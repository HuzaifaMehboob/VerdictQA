import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gitRepoReader } from '../src';

describe('gitRepoReader', () => {
  let top: string;
  let repoDir: string;
  beforeEach(() => {
    top = mkdtempSync(path.join(tmpdir(), 'qa-reader-'));
    repoDir = path.join(top, 'repo');
    mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    mkdirSync(path.join(top, 'repo-other'));
    writeFileSync(path.join(top, 'key.pem'), 'outside');
    writeFileSync(path.join(top, 'repo-other', 'a.ts'), 'outside');
    writeFileSync(path.join(repoDir, 'src', 'a.ts'), 'inside');
  });
  afterEach(() => rmSync(top, { recursive: true, force: true }));

  const read = (file: string, dir = repoDir) =>
    gitRepoReader({ repoDir: dir, baseSha: 'a'.repeat(40) }).readFile('head', file);

  it('never follows a symlink, or a linked folder, out of the checkout', async () => {
    symlinkSync(path.join(top, 'key.pem'), path.join(repoDir, 'notes.ts'));
    symlinkSync('../repo-other', path.join(repoDir, 'lib'));
    expect(await read('notes.ts')).toBeNull();
    expect(await read('lib/a.ts')).toBeNull();
    expect(await read('../key.pem')).toBeNull();
  });

  it('reads files, links inside the checkout, and a checkout behind a symlink', async () => {
    symlinkSync('src/a.ts', path.join(repoDir, 'alias.ts'));
    symlinkSync(repoDir, path.join(top, 'linked'));
    expect(await read('src/a.ts')).toBe('inside');
    expect(await read('alias.ts')).toBe('inside');
    expect(await read('src/a.ts', path.join(top, 'linked'))).toBe('inside');
    expect(await read('missing.ts')).toBeNull();
  });
});
