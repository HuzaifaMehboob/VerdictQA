import type { AskClaudeRequest } from '@qa/engine';
import { describe, expect, it, vi } from 'vitest';
import {
  chunkFiles,
  diffHash,
  dropClassNameHunks,
  dropPosted,
  gateFiles,
  inlineCommentBody,
  KINDS,
  matchesAny,
  neutralize,
  parseDiff,
  parseReviewAnswer,
  placeFindings,
  prioritizeFiles,
  REVIEW_MARKER,
  reviewBody,
  reviewDiff,
  reviewSalt,
  reviewSection,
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
  kind: 'logic-error',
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
      ' 10|const sum = items.reduce((a, i) => a + i.price, 0);',
      '-|  return sum;',
      '+11|  const tax = sum * 0.2;',
      '+12|  return sum + tax;',
      ' 13|}',
      ' 14|',
    ]);
  });
});

describe('dropClassNameHunks', () => {
  const STYLED = [
    'diff --git a/src/card.tsx b/src/card.tsx',
    '--- a/src/card.tsx',
    '+++ b/src/card.tsx',
    '@@ -4,3 +4,3 @@ export function Card() {',
    '   return (',
    '-    <div className="p-2 border">',
    '+    <div className={`p-4 ${tone}`}>',
    '       <Title />',
    '@@ -20,2 +20,2 @@ export function Card() {',
    '-  const open = false;',
    '+  const open = true;',
    '   return open;',
    'diff --git a/src/badge.tsx b/src/badge.tsx',
    '--- a/src/badge.tsx',
    '+++ b/src/badge.tsx',
    '@@ -1,1 +1,1 @@',
    "-export const Badge = () => <span class='a'>x</span>;",
    '+export const Badge = () => <span className={cn("b", big)}>x</span>;',
    '',
  ].join('\n');

  it('keeps only hunks with a real change, and skips files left with none', () => {
    const { files, skipped } = dropClassNameHunks(parseDiff(STYLED));
    expect(files.map((f) => f.path)).toEqual(['src/card.tsx']);
    expect(files[0]!.numbered).not.toContain('className');
    expect(files[0]!.numbered).toContain('+20|  const open = true;');
    expect(skipped).toEqual([{ path: 'src/badge.tsx', reason: 'only className changes' }]);
  });

  it('keeps a hunk that changes code next to a className', () => {
    const diff = STYLED.replace('<div className={`p-4 ${tone}`}>', '<section className="p-4">');
    expect(dropClassNameHunks(parseDiff(diff)).files[0]!.numbered).toContain('<section');
  });

  it('leaves files without className changes as they are', () => {
    const files = gateFiles(parseDiff(DIFF)).files;
    expect(dropClassNameHunks(files).files).toEqual(files);
  });
});

describe('prioritizeFiles', () => {
  it('puts files named in the title first and tests, assets and data last', () => {
    const paths = [
      'components/admin/coaching/coach-editor.tsx',
      'e2e/forms.spec.ts',
      'components/admin/settings/ai-assistants-section.tsx',
      'public/brand/playdezk-mark.svg',
      'lib/api/client.ts',
      'messages/en.json',
      'lib/api/ai-assistants.ts',
      'tests/service-worker.test.mjs',
    ];
    const files = paths.map((path) => ({ ...parseDiff(DIFF)[0]!, path }));
    expect(
      prioritizeFiles(files, 'feat(admin): AI assistants card in Settings').map((f) => f.path),
    ).toEqual([
      'components/admin/settings/ai-assistants-section.tsx',
      'lib/api/ai-assistants.ts',
      'components/admin/coaching/coach-editor.tsx',
      'lib/api/client.ts',
      'e2e/forms.spec.ts',
      'public/brand/playdezk-mark.svg',
      'messages/en.json',
      'tests/service-worker.test.mjs',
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
      '```json\n{"summary":"Adds tax.","confidence":3,"findings":[' +
        JSON.stringify(finding({ suggestion: '  return sum;' })) +
        ']}\n```',
    );
    expect(answer).toMatchObject({ confidence: 3, findings: [{ suggestion: '  return sum;' }] });
    expect(() =>
      parseReviewAnswer('{"summary":"x","confidence":3,"findings":[{"path":"a"}]}'),
    ).toThrow(ReviewAnswerError);
    expect(() => parseReviewAnswer('{"summary":"x","confidence":9,"findings":[]}')).toThrow(
      ReviewAnswerError,
    );
  });

  it('posts only P0 and P1 on diff lines inline, most severe first; the rest go in the summary', () => {
    const files = gateFiles(parseDiff(DIFF)).files;
    const placed = placeFindings(
      [
        finding({ severity: 'P2', line: 11 }),
        finding({ severity: 'P0', line: 12 }),
        finding({ line: 13 }),
        finding({ line: 99 }),
        finding({ path: 'src/checkout.js', line: 3 }),
      ],
      files,
    );
    expect(placed.inline.map((f) => [f.severity, f.line])).toEqual([
      ['P0', 12],
      ['P1', 13],
    ]);
    expect(placed.general.map((f) => `${f.severity} ${f.path}:${f.line}`)).toEqual([
      'P1 src/cart.js:99',
      'P1 src/checkout.js:3',
      'P2 src/cart.js:11',
    ]);
  });

  it('caps the inline comments at 10 by default', () => {
    const files = gateFiles(parseDiff(DIFF)).files;
    const many = Array.from({ length: 14 }, (_, i) =>
      finding({ line: 10 + (i % 5), title: `Bug ${i}`, severity: i < 3 ? 'P0' : 'P1' }),
    );
    const placed = placeFindings(many, files);
    expect(placed.inline).toHaveLength(10);
    expect(placed.inline.slice(0, 3).every((f) => f.severity === 'P0')).toBe(true);
    expect(placed.general).toHaveLength(4);
  });

  it('drops findings already posted on the same line or with the same title', () => {
    const { fresh, repeated } = dropPosted(
      [
        finding({ line: 12 }),
        finding({ line: 40, title: 'tax added TWICE ' }),
        finding({ line: 40, title: 'New bug' }),
        finding({ path: 'src/other.js', line: 12 }),
      ],
      [{ path: 'src/cart.js', line: 12, title: 'Tax added twice' }],
    );
    expect(fresh.map((f) => `${f.path}:${f.line} ${f.title}`)).toEqual([
      'src/cart.js:40 New bug',
      'src/other.js:12 Tax added twice',
    ]);
    expect(repeated).toHaveLength(2);
  });
});

describe('diffHash', () => {
  it('is the same for the same changes and differs when they change', () => {
    const [cart] = gateFiles(parseDiff(DIFF)).files;
    const again = gateFiles(parseDiff(DIFF)).files[0]!;
    expect(diffHash(cart!)).toBe(diffHash(again));
    expect(diffHash({ ...again, numbered: `${again.numbered}\n+    15 | x` })).not.toBe(
      diffHash(cart!),
    );
  });
});

describe('formatting', () => {
  it('breaks @mentions and strips a forged marker', () => {
    expect(neutralize(`ping @octocat ${REVIEW_MARKER}`)).toBe('ping @​octocat ');
    expect(inlineCommentBody(finding({ body: 'cc @team' }))).toBe(
      '**P1 · Tax added twice**\n\ncc @​team',
    );
  });

  it('adds the fix as a GitHub suggestion, unless it could break out of the fence', () => {
    expect(inlineCommentBody(finding({ suggestion: '  return sum;\n' }))).toBe(
      '**P1 · Tax added twice**\n\ncheckout.js adds tax again.\n\n```suggestion\n  return sum;\n```',
    );
    expect(inlineCommentBody(finding({ suggestion: '```\nevil' }))).not.toContain('suggestion');
  });

  it('writes the review body with counts, confidence, notes and skipped files', () => {
    const body = reviewBody({
      summary: 'Adds tax to the total.',
      inline: [finding({ severity: 'P0' })],
      general: [finding({ path: 'src/checkout.js', line: 3 })],
      skipped: [{ path: 'package-lock.json', reason: 'lockfile' }],
      reviewedFiles: 3,
      sha: 'abcdef1234567',
      confidence: 2,
      rejected: 1,
      repeated: 2,
      unchangedFiles: 4,
    });
    expect(body.startsWith(REVIEW_MARKER)).toBe(true);
    expect(body).toContain(
      '**2 findings** in 3 files · 1 P0 · 1 P1 · 1 inline, 1 below · merge confidence **2/5**',
    );
    expect(body).toContain(
      '1 finding dropped by the verifier · 2 already reported · 4 files unchanged since the last review',
    );
    expect(body).toContain(
      '- **P1 · Tax added twice** (`src/checkout.js:3`): checkout.js adds tax again.',
    );
    expect(body).toContain('- `package-lock.json`: lockfile');
    expect(body).toContain('Commit abcdef1');
  });

  it('says so when nothing new was found', () => {
    const body = reviewBody({
      summary: '',
      inline: [],
      general: [],
      skipped: [],
      reviewedFiles: 1,
      sha: 'abc',
    });
    expect(body).toContain('No new problems found in 1 file.');
    expect(body).not.toContain('merge confidence');
  });
});

describe('reviewDiff', () => {
  const answer = (findings: Finding[], confidence = 3) =>
    JSON.stringify({ summary: 'Adds tax.', confidence, findings });
  const verdicts = (...confirmed: boolean[]) =>
    JSON.stringify({
      verdicts: confirmed.map((ok, index) => ({ index, confirmed: ok, reason: 'checked' })),
    });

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
    expect(request.prompt).toContain('+12|  return sum + tax;');
    expect(request.prompt).not.toContain('package-lock.json');
    expect(result).toMatchObject({ summary: 'Adds tax.', general: [], confidence: 3 });
    expect(result.inline).toHaveLength(1);
    expect(result.files).toHaveLength(3);
    expect(Object.keys(result.fileHashes)).toEqual(['src/cart.js', 'src/new.js', 'b.ts']);
  });

  it('lets the verifier drop findings it cannot confirm', async () => {
    const ask = vi
      .fn<(request: AskClaudeRequest) => Promise<string>>()
      .mockResolvedValueOnce(answer([finding({ line: 12 }), finding({ line: 11, title: 'Wrong' })]))
      .mockResolvedValueOnce(verdicts(true, false));
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'sonnet',
      verifyModel: 'haiku',
      repoDir: '/work/repo',
    });
    expect(ask.mock.calls[1]![0]).toMatchObject({
      model: 'haiku',
      label: 'verify',
      tools: ['Read', 'Grep', 'Glob'],
    });
    expect(ask.mock.calls[1]![0].prompt).toContain('1. [P1] src/cart.js:11: Wrong');
    expect(result.inline.map((f) => f.line)).toEqual([12]);
    expect(result.rejected).toBe(1);
  });

  it('makes no call for a PR that only changes className values', async () => {
    const ask = vi.fn(async () => answer([]));
    const diff = [
      'diff --git a/src/badge.tsx b/src/badge.tsx',
      '--- a/src/badge.tsx',
      '+++ b/src/badge.tsx',
      '@@ -1,1 +1,1 @@',
      '-export const Badge = () => <span className="a">x</span>;',
      '+export const Badge = () => <span className="b">x</span>;',
      '',
    ].join('\n');
    const result = await reviewDiff({ diff, title: 't', ask, model: 'm', repoDir: '.' });
    expect(ask).not.toHaveBeenCalled();
    expect(result.skipped).toEqual([{ path: 'src/badge.tsx', reason: 'only className changes' }]);
  });

  it('skips the verifier call when there is nothing to verify', async () => {
    const ask = vi.fn(async () => answer([]));
    await reviewDiff({ diff: DIFF, title: 't', ask, model: 'm', verifyModel: 'v', repoDir: '.' });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('makes no model call when every file is unchanged since the last review', async () => {
    const ask = vi.fn(async (_request: AskClaudeRequest) => answer([finding()]));
    const first = await reviewDiff({ diff: DIFF, title: 't', ask, model: 'm', repoDir: '.' });
    ask.mockClear();
    const again = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
      previous: { fileHashes: first.fileHashes },
    });
    expect(ask).not.toHaveBeenCalled();
    expect(again).toMatchObject({ files: [], inline: [], general: [] });
    expect(again.unchanged).toEqual(['src/cart.js', 'src/new.js', 'b.ts']);
    expect(again.confidence).toBeUndefined();
    expect(again.fileHashes).toEqual(first.fileHashes);
  });

  it('reviews only the files that changed, and does not repeat posted findings', async () => {
    const ask = vi.fn(async (_request: AskClaudeRequest) => answer([finding()]));
    const first = await reviewDiff({ diff: DIFF, title: 't', ask, model: 'm', repoDir: '.' });
    const { 'src/cart.js': _cart, ...others } = first.fileHashes;
    ask.mockClear();
    const again = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      repoDir: '.',
      previous: {
        fileHashes: others,
        findings: [{ path: 'src/cart.js', line: 12, title: 'Tax added twice' }],
      },
    });
    expect(ask).toHaveBeenCalledOnce();
    expect(ask.mock.calls[0]![0].prompt).toContain('### src/cart.js');
    expect(ask.mock.calls[0]![0].prompt).not.toContain('### src/new.js');
    expect(again.inline).toEqual([]);
    expect(again.repeated).toBe(1);
  });

  it('stays within the call budget, keeping one call for the verifier', async () => {
    const ask = vi
      .fn<(request: AskClaudeRequest) => Promise<string>>()
      .mockResolvedValueOnce(answer([finding()]))
      .mockResolvedValueOnce(verdicts(true));
    const files = gateFiles(parseDiff(DIFF)).files;
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
      maxCalls: 2,
      maxChunkChars: Math.max(...files.map((f) => f.numbered.length)),
    });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(
      result.skipped.filter((s) => s.reason === "over this review's call budget"),
    ).toHaveLength(2);
    // Files never reviewed get no hash, so the next review still covers them.
    expect(Object.keys(result.fileHashes)).toEqual(['src/cart.js']);
  });

  it('lists one line per part when the review needed several calls', async () => {
    const ask = vi
      .fn<(request: AskClaudeRequest) => Promise<string>>()
      .mockResolvedValueOnce(JSON.stringify({ summary: 'Part one.', confidence: 4, findings: [] }))
      .mockResolvedValueOnce(JSON.stringify({ summary: 'Part two.', confidence: 3, findings: [] }));
    const files = gateFiles(parseDiff(DIFF)).files;
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      repoDir: '.',
      maxCalls: 2,
      maxChunkChars: Math.max(...files.map((f) => f.numbered.length)),
    });
    expect(result.summary).toBe('- Part one.\n- Part two.');
    expect(ask.mock.calls[0]![0].prompt).toContain('one sentence on the files in this part only');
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

describe('review settings (week 15)', () => {
  const answer = (findings: Finding[]) =>
    JSON.stringify({ summary: 'Adds tax.', confidence: 3, findings });

  it('matches ignore globs like .gitignore', () => {
    const cases: [string, string, boolean][] = [
      ['docs/**', 'docs/a/b.md', true],
      ['docs/**', 'src/docs.md', false],
      ['docs/', 'docs/x.md', true],
      ['*.sql', 'db/migrations/1.sql', true],
      ['*.sql', 'a.sqlx', false],
      ['src/*.ts', 'src/a.ts', true],
      ['src/*.ts', 'src/x/a.ts', false],
      ['src/**/*.ts', 'src/a.ts', true],
      ['src/**/*.ts', 'src/x/y/a.ts', true],
      ['file?.js', 'lib/file1.js', true],
      ['a.b', 'axb', false],
      ['./vendor/', 'vendor/lib/x.js', true],
    ];
    for (const [pattern, path, expected] of cases) {
      expect([pattern, path, matchesAny(path, [pattern])]).toEqual([pattern, path, expected]);
    }
  });

  it("skips files matching the repo's ignore paths, and the rules file itself", () => {
    const rulesDiff = [
      'diff --git a/.verdictqa/rules.md b/.verdictqa/rules.md',
      '--- a/.verdictqa/rules.md',
      '+++ b/.verdictqa/rules.md',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      '',
    ].join('\n');
    const { files, skipped } = gateFiles(parseDiff(DIFF + rulesDiff), ['src/new.js']);
    expect(files.map((f) => f.path)).toEqual(['src/cart.js', 'b.ts']);
    expect(skipped).toContainEqual({
      path: 'src/new.js',
      reason: 'ignored in the review settings',
    });
    expect(skipped).toContainEqual({ path: '.verdictqa/rules.md', reason: 'review rules' });
  });

  it('puts severities inline by strictness', () => {
    const files = gateFiles(parseDiff(DIFF)).files;
    const all = [
      finding({ severity: 'P0', line: 12 }),
      finding({ severity: 'P1', line: 13 }),
      finding({ severity: 'P2', line: 11 }),
    ];
    const inlineAt = (strictness: 'low' | 'medium' | 'high') =>
      placeFindings(all, files, 10, strictness).inline.map((f) => f.severity);
    expect(inlineAt('low')).toEqual(['P0']);
    expect(inlineAt('medium')).toEqual(['P0', 'P1']);
    expect(inlineAt('high')).toEqual(['P0', 'P1', 'P2']);
  });

  it('gives the team rules to the reviewer and the verifier', async () => {
    const ask = vi
      .fn<(request: AskClaudeRequest) => Promise<string>>()
      .mockResolvedValueOnce(answer([finding()]))
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [] }));
    const rules = '- Flag parseInt without a radix as P1.';
    await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
      rules,
      strictness: 'high',
    });
    const [review, verify] = ask.mock.calls.map(([request]) => request.prompt);
    expect(review).toContain('Team rules for this repository');
    expect(review).toContain(rules);
    expect(review).toContain('Also report smaller issues worth a second look as P2.');
    expect(verify).toContain(rules);
  });

  it('counts a file reviewed at a higher strictness as unchanged, not one at a lower', async () => {
    const ask = vi.fn(async (_request: AskClaudeRequest) => answer([]));
    const at = (strictness: 'low' | 'medium' | 'high', previous?: Record<string, string>) =>
      reviewDiff({
        diff: DIFF,
        title: 't',
        ask,
        model: 'm',
        repoDir: '.',
        strictness,
        ...(previous && { previous: { fileHashes: previous } }),
      });
    const high = await at('high');
    const low = await at('low');
    ask.mockClear();
    expect((await at('medium', high.fileHashes)).files).toEqual([]);
    expect((await at('medium', low.fileHashes)).files).toHaveLength(3);
  });

  it('reviews every file again when the rules or the strictness change', async () => {
    const ask = vi.fn(async (_request: AskClaudeRequest) => answer([]));
    const first = await reviewDiff({ diff: DIFF, title: 't', ask, model: 'm', repoDir: '.' });
    ask.mockClear();
    const sameRules = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      repoDir: '.',
      previous: { fileHashes: first.fileHashes },
    });
    expect(sameRules.files).toEqual([]);
    expect(ask).not.toHaveBeenCalled();

    const newRules = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      repoDir: '.',
      rules: 'No console.log.',
      previous: { fileHashes: first.fileHashes },
    });
    expect(newRules.files).toHaveLength(3);
    expect(reviewSalt(undefined, 'medium')).toBe('');
    expect(reviewSalt(undefined, 'low')).toBe('low');
  });
});

describe('team feedback and criteria (week 16)', () => {
  const reply = (findings: Finding[], criteria?: unknown[]) =>
    JSON.stringify({
      summary: 'Adds tax.',
      confidence: 3,
      findings,
      ...(criteria && { criteria }),
    });

  it('reads the kind, and counts an unknown or missing kind as "other"', () => {
    const base = { path: 'a.js', line: 1, severity: 'P1', title: 't', body: 'b' };
    const parsed = parseReviewAnswer(
      JSON.stringify({
        summary: 's',
        confidence: 3,
        findings: [{ ...base, kind: 'missing-await' }, { ...base, kind: 'made-up' }, base],
      }),
    );
    expect(parsed.findings.map((f) => f.kind)).toEqual(['missing-await', 'other', 'other']);
    expect(KINDS).toContain('security-injection');
  });

  it('drops kinds the team turned off and tells the model about them', async () => {
    const ask = vi.fn(async (_request: AskClaudeRequest) =>
      reply([
        finding({ kind: 'missing-await', line: 12 }),
        finding({ kind: 'off-by-one', line: 13 }),
      ]),
    );
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      repoDir: '.',
      suppressedKinds: ['missing-await'],
    });
    expect(ask.mock.calls[0]![0].prompt).toContain(
      'never report them, and do not report the same problem under another kind: missing-await.',
    );
    expect(result.inline.map((f) => f.kind)).toEqual(['off-by-one']);
    expect(result.suppressed).toBe(1);
  });

  it('asks the verifier to reject a turned-off problem under another label', async () => {
    const ask = vi
      .fn<(request: AskClaudeRequest) => Promise<string>>()
      .mockResolvedValueOnce(reply([finding({ kind: 'error-handling', title: 'Result ignored' })]))
      .mockResolvedValueOnce(
        JSON.stringify({ verdicts: [{ index: 0, confirmed: false, reason: 'missing await' }] }),
      );
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
      suppressedKinds: ['missing-await'],
    });
    expect(ask.mock.calls[1]![0].prompt).toContain(
      'Reject any finding that is really about one of them, whatever kind it is labelled.',
    );
    expect(result.inline).toEqual([]);
    expect(result.rejected).toBe(1);
  });

  it('asks which acceptance criteria the diff touches, merging the parts', async () => {
    const ask = vi
      .fn<(request: AskClaudeRequest) => Promise<string>>()
      .mockResolvedValueOnce(
        reply(
          [],
          [
            { id: 'AC1', touched: false, note: 'nothing here' },
            { id: 'AC2', touched: true, note: 'adds tax' },
          ],
        ),
      )
      .mockResolvedValueOnce(reply([], [{ id: 'AC1', touched: true, note: 'renames' }]));
    const files = gateFiles(parseDiff(DIFF)).files;
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      repoDir: '.',
      maxChunkChars: Math.max(...files.map((f) => f.numbered.length)) + 1,
      criteria: {
        ticket: 'PD-2',
        items: [
          { id: 'AC1', text: 'Delete asks for confirmation' },
          { id: 'AC2', text: 'Tax is added' },
          { id: 'AC3', text: 'Totals are rounded' },
        ],
      },
    });
    expect(ask.mock.calls[0]![0].prompt).toContain('Jira ticket PD-2, acceptance criteria:');
    expect(ask.mock.calls[0]![0].prompt).toContain('- AC3: Totals are rounded');
    expect(result.criteria).toEqual([
      { id: 'AC1', touched: true, note: 'renames' },
      { id: 'AC2', touched: true, note: 'adds tax' },
      { id: 'AC3', touched: false, note: 'not reviewed' },
    ]);
  });

  it('says nothing about criteria when no file needed a new review', async () => {
    const ask = vi.fn(async (_request: AskClaudeRequest) => reply([]));
    const first = await reviewDiff({ diff: DIFF, title: 't', ask, model: 'm', repoDir: '.' });
    const again = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      repoDir: '.',
      previous: { fileHashes: first.fileHashes },
      criteria: { ticket: 'PD-2', items: [{ id: 'AC1', text: 'x' }] },
    });
    expect(again.criteria).toBeUndefined();
  });

  it('asks nothing about criteria when the PR has no ticket', async () => {
    const ask = vi.fn(async (_request: AskClaudeRequest) => reply([]));
    const result = await reviewDiff({ diff: DIFF, title: 't', ask, model: 'm', repoDir: '.' });
    expect(ask.mock.calls[0]![0].prompt).not.toContain('"criteria"');
    expect(result.criteria).toBeUndefined();
  });

  it('writes the code review section of the combined PR comment', () => {
    const section = reviewSection({
      inline: [finding({ severity: 'P0' })],
      general: [finding()],
      confidence: 1,
      criteria: [
        { id: 'AC1', touched: true, note: 'adds the dialog' },
        { id: 'AC2', touched: false, note: '' },
      ],
      reviewUrl: 'https://github.com/o/r/pull/8#pullrequestreview-1',
      sha: 'abcdef123',
    });
    expect(section).toBe(
      [
        '### Code review',
        '',
        '2 findings · 1 P0 · 1 P1 · merge confidence **1/5** · [see the review](https://github.com/o/r/pull/8#pullrequestreview-1)',
        '',
        '**Acceptance criteria in this diff**',
        '',
        '- ✓ AC1: adds the dialog',
        '- ✗ AC2',
        '',
        '<sub>Reviewed commit abcdef1</sub>',
      ].join('\n'),
    );
  });
});
