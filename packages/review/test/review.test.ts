import type { AskClaudeRequest } from '@qa/engine';
import { describe, expect, it, vi } from 'vitest';
import {
  chunkFiles,
  gateFiles,
  inlineCommentBody,
  neutralize,
  parseDiff,
  parseReviewAnswer,
  placeFindings,
  REVIEW_MARKER,
  reviewBody,
  reviewDiff,
  ReviewAnswerError,
  type Finding,
} from '../src';

const DIFF = [
  'diff --git a/src/cart.js b/src/cart.js',
  'index 1111111..2222222 100644',
  '--- a/src/cart.js',
  '+++ b/src/cart.js',
  '@@ -10,4 +10,5 @@ export function total(items) {',
  ' const sum = items.reduce((a, i) => a + i.price, 0);',
  '-  return sum;',
  '+  const tax = sum * 0.2;',
  '+  return sum + tax;',
  ' }',
  ' ',
  'diff --git a/src/new.js b/src/new.js',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/src/new.js',
  '@@ -0,0 +1,2 @@',
  '+export const a = 1;',
  '+export const b = 2;',
  'diff --git a/old.js b/old.js',
  'deleted file mode 100644',
  'index 4444444..0000000',
  '--- a/old.js',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-gone();',
  'diff --git a/package-lock.json b/package-lock.json',
  'index 5555555..6666666 100644',
  '--- a/package-lock.json',
  '+++ b/package-lock.json',
  '@@ -1 +1 @@',
  '-{"v":1}',
  '+{"v":2}',
  'diff --git a/logo.png b/logo.png',
  'index 7777777..8888888 100644',
  'Binary files a/logo.png and b/logo.png differ',
  'diff --git a/a.ts b/b.ts',
  'similarity index 90%',
  'rename from a.ts',
  'rename to b.ts',
  'index 9999999..aaaaaaa 100644',
  '--- a/a.ts',
  '+++ b/b.ts',
  '@@ -3,2 +3,2 @@',
  ' keep();',
  '-old();',
  '+renamed();',
  '',
].join('\n');

const finding = (over: Partial<Finding> = {}): Finding => ({
  path: 'src/cart.js',
  line: 12,
  severity: 'P1',
  title: 'Tax added twice',
  body: 'checkout.js adds tax again.',
  ...over,
});

describe('parseDiff', () => {
  const files = parseDiff(DIFF);
  const byPath = Object.fromEntries(files.map((f) => [f.path, f]));

  it('reads every file with its status', () => {
    expect(files.map((f) => [f.path, f.status])).toEqual([
      ['src/cart.js', 'modified'],
      ['src/new.js', 'added'],
      ['old.js', 'deleted'],
      ['package-lock.json', 'modified'],
      ['logo.png', 'modified'],
      ['b.ts', 'renamed'],
    ]);
    expect(byPath['logo.png']!.binary).toBe(true);
    expect(byPath['b.ts']!.oldPath).toBe('a.ts');
  });

  it('knows which new-side lines a comment may point at', () => {
    const cart = byPath['src/cart.js']!;
    // Context 10, added 11 and 12, context 13 and 14; the removed line has none.
    expect([...cart.commentable]).toEqual([10, 11, 12, 13, 14]);
    expect(cart).toMatchObject({ additions: 2, deletions: 1 });
    expect(byPath['old.js']!.commentable.size).toBe(0);
  });

  it('numbers each line for the model', () => {
    expect(byPath['src/cart.js']!.numbered.split('\n')).toEqual([
      '@@ -10,4 +10,5 @@ export function total(items) {',
      '     10 | const sum = items.reduce((a, i) => a + i.price, 0);',
      '-       |   return sum;',
      '+    11 |   const tax = sum * 0.2;',
      '+    12 |   return sum + tax;',
      '     13 | }',
      '     14 | ',
    ]);
  });
});

describe('gateFiles and chunkFiles', () => {
  it('drops lockfiles, binaries and deleted files before any model call', () => {
    const { files, skipped } = gateFiles(parseDiff(DIFF));
    expect(files.map((f) => f.path)).toEqual(['src/cart.js', 'src/new.js', 'b.ts']);
    expect(skipped).toEqual([
      { path: 'old.js', reason: 'deleted' },
      { path: 'package-lock.json', reason: 'lockfile' },
      { path: 'logo.png', reason: 'binary' },
    ]);
  });

  it('groups files under a size limit and skips a file over it', () => {
    const { files } = gateFiles(parseDiff(DIFF));
    const sizes = files.map((f) => f.numbered.length);
    const { chunks, skipped } = chunkFiles(files, sizes[0]! + sizes[1]!);
    expect(chunks.map((c) => c.map((f) => f.path))).toEqual([
      ['src/cart.js', 'src/new.js'],
      ['b.ts'],
    ]);
    expect(skipped).toEqual([]);
    expect(chunkFiles(files, 10).skipped).toHaveLength(3);
  });
});

describe('parseReviewAnswer and placeFindings', () => {
  it('accepts a fenced JSON answer and rejects a bad one', () => {
    const answer = parseReviewAnswer(
      '```json\n{"summary":"Adds tax.","findings":[' + JSON.stringify(finding()) + ']}\n```',
    );
    expect(answer.findings).toHaveLength(1);
    expect(() => parseReviewAnswer('{"summary":"x","findings":[{"path":"a"}]}')).toThrow(
      ReviewAnswerError,
    );
  });

  it('puts findings on diff lines inline, the rest in the summary, most severe first', () => {
    const files = gateFiles(parseDiff(DIFF)).files;
    const placed = placeFindings(
      [
        finding({ severity: 'P2', line: 11 }),
        finding({ severity: 'P0', line: 12 }),
        finding({ line: 99 }),
        finding({ path: 'src/checkout.js', line: 3 }),
      ],
      files,
    );
    expect(placed.inline.map((f) => [f.severity, f.line])).toEqual([
      ['P0', 12],
      ['P2', 11],
    ]);
    expect(placed.general.map((f) => `${f.path}:${f.line}`)).toEqual([
      'src/cart.js:99',
      'src/checkout.js:3',
    ]);
  });
});

describe('formatting', () => {
  it('breaks @mentions and strips a forged marker', () => {
    expect(neutralize(`ping @octocat ${REVIEW_MARKER}`)).toBe('ping @​octocat ');
    expect(inlineCommentBody(finding({ body: 'cc @team' }))).toBe(
      '**P1 · Tax added twice**\n\ncc @​team',
    );
  });

  it('writes the review body with counts, findings off the diff and skipped files', () => {
    const body = reviewBody({
      summary: 'Adds tax to the total.',
      inline: [finding({ severity: 'P0' })],
      general: [finding({ path: 'src/checkout.js', line: 3 })],
      skipped: [{ path: 'package-lock.json', reason: 'lockfile' }],
      reviewedFiles: 3,
      sha: 'abcdef1234567',
    });
    expect(body.startsWith(REVIEW_MARKER)).toBe(true);
    expect(body).toContain('**2 findings** in 3 files · 1 P0 · 1 P1 · 1 inline, 1 below');
    expect(body).toContain(
      '- **P1 · Tax added twice** (`src/checkout.js:3`): checkout.js adds tax again.',
    );
    expect(body).toContain('- `package-lock.json`: lockfile');
    expect(body).toContain('Commit abcdef1');
  });

  it('says so when nothing was found', () => {
    const body = reviewBody({
      summary: '',
      inline: [],
      general: [],
      skipped: [],
      reviewedFiles: 1,
      sha: 'abc',
    });
    expect(body).toContain('No problems found in 1 file.');
  });
});

describe('reviewDiff', () => {
  const answer = (findings: Finding[]) => JSON.stringify({ summary: 'Adds tax.', findings });

  it('asks once per chunk with read-only tools in the checkout, then places the findings', async () => {
    const ask = vi.fn(async (_request: AskClaudeRequest) => answer([finding()]));
    const result = await reviewDiff({
      diff: DIFF,
      title: 'Add tax',
      ask,
      model: 'claude-sonnet-5-5',
      repoDir: '/work/repo',
    });
    expect(ask).toHaveBeenCalledTimes(1);
    const request = ask.mock.calls[0]![0];
    expect(request).toMatchObject({
      model: 'claude-sonnet-5-5',
      step: 'review',
      tools: ['Read', 'Grep', 'Glob'],
      cwd: '/work/repo',
    });
    expect(request.prompt).toContain('+    12 |   return sum + tax;');
    expect(request.prompt).not.toContain('package-lock.json');
    expect(result).toMatchObject({ summary: 'Adds tax.', general: [] });
    expect(result.inline).toHaveLength(1);
    expect(result.files).toHaveLength(3);
  });

  it('retries once on an invalid answer', async () => {
    const ask = vi
      .fn<(request: AskClaudeRequest) => Promise<string>>()
      .mockResolvedValueOnce('not json')
      .mockResolvedValueOnce(answer([]));
    const result = await reviewDiff({ diff: DIFF, title: 't', ask, model: 'm', repoDir: '.' });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(result.inline).toEqual([]);
  });

  it('makes no model call when only lockfiles changed', async () => {
    const ask = vi.fn(async () => answer([]));
    const lockOnly = DIFF.slice(
      DIFF.indexOf('diff --git a/package-lock.json'),
      DIFF.indexOf('diff --git a/logo.png'),
    );
    const result = await reviewDiff({ diff: lockOnly, title: 't', ask, model: 'm', repoDir: '.' });
    expect(ask).not.toHaveBeenCalled();
    expect(result.skipped).toEqual([{ path: 'package-lock.json', reason: 'lockfile' }]);
  });
});
