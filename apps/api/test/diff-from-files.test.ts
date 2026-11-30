import { describe, expect, it } from 'vitest';
import { parseDiff } from '@qa/review';
import { diffFromFiles } from '../src/github/diff-from-files';

describe('diffFromFiles', () => {
  it('rebuilds a diff the review parser reads like a real one', () => {
    const files = parseDiff(
      diffFromFiles([
        { filename: 'src/a.ts', status: 'modified', patch: '@@ -1,2 +1,2 @@\n a\n-b\n+c' },
        { filename: 'src/new.ts', status: 'added', patch: '@@ -0,0 +1,1 @@\n+x' },
        { filename: 'src/old.ts', status: 'removed', patch: '@@ -1,1 +0,0 @@\n-y' },
        {
          filename: 'src/to.ts',
          previous_filename: 'src/from.ts',
          status: 'renamed',
          patch: '@@ -1,1 +1,1 @@\n-p\n+q',
        },
        { filename: 'logo.png', status: 'added' },
        { filename: 'docs/my notes.md', status: 'modified', patch: '@@ -3,1 +3,1 @@\n-m\n+n' },
      ]),
    );
    expect(
      files.map(({ path, status, binary, additions, deletions, oldPath }) => ({
        path,
        status,
        binary,
        additions,
        deletions,
        ...(oldPath ? { oldPath } : {}),
      })),
    ).toEqual([
      { path: 'src/a.ts', status: 'modified', binary: false, additions: 1, deletions: 1 },
      { path: 'src/new.ts', status: 'added', binary: false, additions: 1, deletions: 0 },
      { path: 'src/old.ts', status: 'deleted', binary: false, additions: 0, deletions: 1 },
      {
        path: 'src/to.ts',
        status: 'renamed',
        binary: false,
        additions: 1,
        deletions: 1,
        oldPath: 'src/from.ts',
      },
      { path: 'logo.png', status: 'added', binary: true, additions: 0, deletions: 0 },
      { path: 'docs/my notes.md', status: 'modified', binary: false, additions: 1, deletions: 1 },
    ]);
    expect([...files[0]!.commentable]).toEqual([1, 2]);
    expect([...files[5]!.commentable]).toEqual([3]);
  });
});
