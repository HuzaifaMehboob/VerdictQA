import { MaxTurnsError, type AskClaudeRequest } from '@qa/engine';
import { describe, expect, it, vi } from 'vitest';
import {
  chunkFiles,
  diffHash,
  dropClassNameHunks,
  dropPosted,
  gateFiles,
  inlineCommentBody,
  isOutputPath,
  KINDS,
  matchesAny,
  mergeDuplicates,
  neutralize,
  parseDiff,
  parseReviewAnswer,
  placeFindings,
  prioritizeFiles,
  READ_ONLY_TOOLS,
  REVIEW_MARKER,
  reviewBody,
  reviewDiff,
  reviewPrompt,
  reviewSystem,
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
      'public/brand/logo-mark.svg',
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
      'public/brand/logo-mark.svg',
      'messages/en.json',
      'tests/service-worker.test.mjs',
    ]);
  });
});

describe('gateFiles and chunkFiles', () => {
  it('drops lockfiles, binaries and deleted files that declared nothing before any model call', () => {
    const { files, skipped } = gateFiles(parseDiff(DIFF));
    expect(files.map((f) => f.path)).toEqual(['src/cart.js', 'src/new.js', 'b.ts']);
    expect(skipped).toEqual([
      { path: 'old.js', reason: 'deleted' },
      { path: 'package-lock.json', reason: 'lockfile' },
      { path: 'logo.png', reason: 'binary' },
    ]);
  });

  const change = (file: string, line = '+x();') =>
    `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -0,0 +1 @@\n${line}\n`;
  const removal = (file: string, ...lines: string[]) =>
    [
      `diff --git a/${file} b/${file}`,
      'deleted file mode 100644',
      `--- a/${file}`,
      '+++ /dev/null',
      `@@ -1,${lines.length} +0,0 @@`,
      ...lines.map((line) => `-${line}`),
      '',
    ].join('\n');

  it('skips build output, but not source folders that happen to be called build or out', () => {
    const output = ['build/a.js', 'out/a.js', 'apps/web/build/a.js', 'packages/ui/out/a.js'];
    const always = ['src/dist/a.js', 'apps/web/.next/a.js', 'a/node_modules/b/index.js'];
    const source = [
      'src/build/a.ts',
      'packages/build/a.ts',
      'apps/web/src/out/a.ts',
      'cmd/build/a.go',
    ];
    for (const file of [...output, ...always]) expect(isOutputPath(file), file).toBe(true);
    for (const file of source) expect(isOutputPath(file), file).toBe(false);
    const { files, skipped } = gateFiles(
      parseDiff([...output, ...source].map((f) => change(f)).join('')),
    );
    expect(files.map((f) => f.path)).toEqual(source);
    expect(skipped.map((f) => f.path)).toEqual(output);
  });

  it('keeps what a deleted code file declared, and nothing else of it', () => {
    const diff =
      removal('src/api.ts', "import x from 'x';", 'export function pay() {', '  return x;', '}') +
      removal('app/models.py', 'class Order:', '    def total(self):', '        return 1') +
      removal('src/run.js', 'run();') +
      removal('src/api.test.ts', 'export const fixture = 1;');
    const { files, skipped } = gateFiles(parseDiff(diff));
    expect(files.map((f) => [f.path, f.status, f.numbered])).toEqual([
      ['src/api.ts', 'deleted', '-|export function pay() {'],
      ['app/models.py', 'deleted', '-|class Order:\n-|    def total(self):'],
    ]);
    expect(skipped).toEqual([
      { path: 'src/run.js', reason: 'deleted' },
      { path: 'src/api.test.ts', reason: 'deleted' },
    ]);
  });

  it('asks the reviewer about uses of a deleted API, once', async () => {
    const diff = removal('src/api.ts', 'export function pay() {', '}');
    const left = finding({ path: 'src/cart.js', line: 40, title: 'pay() is gone' });
    const ask = vi.fn(async (_request: AskClaudeRequest) =>
      JSON.stringify({ summary: 's', confidence: 1, findings: [left] }),
    );
    const options = { diff, title: 't', ask, model: 'm', repoDir: '.' };
    const first = await reviewDiff(options);
    expect(ask.mock.calls[0]![0].prompt).toContain(
      '### src/api.ts (deleted)\n-|export function pay() {',
    );
    expect(ask.mock.calls[0]![0].system).toContain('A file marked (deleted)');
    // The use left behind is outside the diff, so it is listed in the summary.
    expect(first.general).toMatchObject([{ path: 'src/cart.js', line: 40 }]);
    ask.mockClear();
    await reviewDiff({ ...options, previous: { fileHashes: first.fileHashes } });
    expect(ask).not.toHaveBeenCalled();
  });

  it('merges a problem two parts report, keeping the most severe', () => {
    const p1 = finding();
    const p0 = finding({ severity: 'P0', title: 'Tax is applied twice' });
    const elsewhere = finding({ line: 13 });
    const otherKind = finding({ kind: 'performance', title: 'Slow' });
    expect(mergeDuplicates([[p1], [p0, elsewhere, otherKind]])).toEqual([p0, elsewhere, otherKind]);
    // One part listing two problems on a line means two problems.
    expect(mergeDuplicates([[p1, p0]])).toEqual([p1, p0]);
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

  it('parses confidenceReason and files', () => {
    const answer = parseReviewAnswer(
      JSON.stringify({
        summary: 'x',
        confidence: 4,
        confidenceReason: 'touches payment retry',
        files: [{ path: 'src/cart.js', change: 'adds a discount cap' }],
        findings: [],
      }),
    );
    expect(answer.confidenceReason).toBe('touches payment retry');
    expect(answer.files).toEqual([{ path: 'src/cart.js', change: 'adds a discount cap' }]);
  });

  it('accepts an answer without confidenceReason or files', () => {
    const answer = parseReviewAnswer('{"summary":"x","confidence":5,"findings":[]}');
    expect(answer.confidenceReason).toBeUndefined();
    expect(answer.files).toEqual([]);
  });

  it('cuts an over-long confidence reason or file note to 300 characters', () => {
    const answer = parseReviewAnswer(
      JSON.stringify({
        summary: 'x',
        confidence: 4,
        confidenceReason: 'r'.repeat(400),
        files: [{ path: 'a.ts', change: 'c'.repeat(400) }],
        findings: [],
      }),
    );
    expect(answer.confidenceReason).toBe('r'.repeat(300));
    expect(answer.files).toEqual([{ path: 'a.ts', change: 'c'.repeat(300) }]);
  });

  it('drops malformed file notes instead of failing', () => {
    const answer = parseReviewAnswer(
      '{"summary":"x","confidence":5,"findings":[],"files":[{"path":"","change":"x"},{"path":"a.ts"},{"path":"b.ts","change":"ok"}]}',
    );
    expect(answer.files).toEqual([{ path: 'b.ts', change: 'ok' }]);
  });

  it('keeps the instructions in one system prompt shared by every part, the material in the prompt', async () => {
    const ask = vi.fn(async (_request: AskClaudeRequest) =>
      JSON.stringify({ summary: 'Fine.', confidence: 5, findings: [] }),
    );
    const files = gateFiles(parseDiff(DIFF)).files;
    await reviewDiff({
      diff: DIFF,
      title: 'Fix tax',
      ask,
      model: 'm',
      repoDir: '.',
      rules: 'Never log card numbers.',
      maxChunkChars: Math.max(...files.map((f) => f.numbered.length)),
    });
    const requests = ask.mock.calls
      .map(([request]) => request)
      .filter((request) => request.label?.startsWith('review part'));
    expect(requests.length).toBeGreaterThan(1);
    expect(new Set(requests.map((r) => r.system)).size).toBe(1);
    expect(requests[0]!.system).toContain('Never log card numbers.');
    const prompt = reviewPrompt({ title: 'Fix tax', files: [files[0]!], part: 1, parts: 2 });
    expect(prompt.startsWith('Pull request: Fix tax')).toBe(true);
    expect(prompt).toContain('(part 1 of 2)');
    expect(prompt).not.toContain('Never log card numbers.');
  });

  it('prompt asks for a confidence reason and one note per file', () => {
    const prompt = reviewSystem({ parts: 1 });
    expect(prompt).toContain('"confidenceReason"');
    expect(prompt).toContain('"files"');
    expect(prompt).toMatch(/below 5.*no findings.*concrete risk/s);
  });

  it('asks for a concrete problem as a finding, not only in the summary or confidence reason', () => {
    const at = (strictness: 'low' | 'medium' | 'high') => reviewSystem({ parts: 1, strictness });
    const rule =
      'A concrete problem you can point to on a numbered line belongs in "findings" (as P2 when it is minor), even if you also mention it in "summary" or "confidenceReason".';
    expect(at('medium')).toContain(rule);
    expect(at('high')).toContain(rule);
    expect(at('low')).not.toContain(rule);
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

  it('names the kinds the team turned off, even when none were left out', () => {
    const base = {
      summary: '',
      inline: [],
      general: [],
      skipped: [],
      reviewedFiles: 1,
      sha: 'abc',
    };
    expect(
      reviewBody({ ...base, suppressed: 1, suppressedKinds: ['missing-await', 'off-by-one'] }),
    ).toContain('turned off by team feedback: `missing-await`, `off-by-one` (1 left out)');
    expect(reviewBody({ ...base, suppressedKinds: ['missing-await'] })).toContain(
      'turned off by team feedback: `missing-await`</sub>',
    );
    expect(reviewBody(base)).not.toContain('team feedback');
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
    expect(ask.mock.calls.filter(([request]) => request.step === 'review')).toHaveLength(1);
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
    const ask = vi.fn(async (_request: AskClaudeRequest) => answer([]));
    await reviewDiff({ diff: DIFF, title: 't', ask, model: 'm', verifyModel: 'v', repoDir: '.' });
    expect(ask.mock.calls.filter(([request]) => request.step === 'review')).toHaveLength(1);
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
    expect(ask.mock.calls.filter(([request]) => request.step === 'review')).toHaveLength(1);
    expect(ask.mock.calls[0]![0].prompt).toContain('### src/cart.js');
    expect(ask.mock.calls[0]![0].prompt).not.toContain('### src/new.js');
    expect(again.inline).toEqual([]);
    expect(again.repeated).toBe(1);
  });

  it('gives reviewer and verifier the turn limit, and retries a part once without tools', async () => {
    const ask = vi
      .fn<(request: AskClaudeRequest) => Promise<string>>()
      .mockRejectedValueOnce(new MaxTurnsError('out of turns'))
      .mockResolvedValueOnce(answer([finding()]))
      .mockResolvedValueOnce(verdicts(true));
    await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
      maxCalls: 2,
      maxTurns: 8,
    });
    const [first, retry, verify] = ask.mock.calls.map(([request]) => request);
    expect(first).toMatchObject({ tools: READ_ONLY_TOOLS, maxTurns: 8 });
    expect(retry!.tools).toBeUndefined();
    expect(verify).toMatchObject({ label: 'verify', tools: READ_ONLY_TOOLS, maxTurns: 8 });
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
    expect(ask.mock.calls[0]![0].system).toContain('one sentence on the files in this part only');
  });

  it('retries once on an invalid answer', async () => {
    const ask = vi
      .fn<(request: AskClaudeRequest) => Promise<string>>()
      .mockResolvedValueOnce('not json')
      .mockResolvedValueOnce(answer([]));
    const result = await reviewDiff({ diff: DIFF, title: 't', ask, model: 'm', repoDir: '.' });
    expect(ask.mock.calls.filter(([request]) => request.step === 'review')).toHaveLength(2);
    expect(result.inline).toEqual([]);
  });

  it('reports each step: reading, every part, verifying, then the summary', async () => {
    const ask = vi.fn(async (request: AskClaudeRequest) =>
      request.label === 'verify'
        ? verdicts(true, true, true)
        : request.step === 'overview'
          ? 'not json'
          : answer([finding()]),
    );
    const files = gateFiles(parseDiff(DIFF)).files;
    const steps: string[] = [];
    await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
      maxChunkChars: Math.max(...files.map((f) => f.numbered.length)),
      onStep: (step) => {
        steps.push(step);
      },
    });
    expect(steps).toEqual([
      'Reading the diff',
      'Reviewing part 1 of 2',
      'Reviewing part 2 of 2',
      'Verifying findings',
      'Writing the summary',
    ]);
  });

  it('skips the steps that do not run, and ignores a failing onStep', async () => {
    const ask = vi.fn(async () => answer([]));
    const steps: string[] = [];
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
      maxCalls: 1,
      onStep: async (step) => {
        steps.push(step);
        throw new Error('GitHub is down');
      },
    });
    // No finding: no verifier. One call allowed: no overview call.
    expect(steps).toEqual(['Reading the diff', 'Reviewing part 1 of 1']);
    expect(result.files).toHaveLength(3);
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
    const reviewSystemPrompt = ask.mock.calls[0]![0].system;
    expect(reviewSystemPrompt).toContain('Team rules for this repository');
    expect(reviewSystemPrompt).toContain(rules);
    expect(reviewSystemPrompt).toContain('Also report smaller issues worth a second look as P2.');
    expect(review).not.toContain(rules);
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

  it('drops kinds the team turned off, except P0, and tells the model about them', async () => {
    const ask = vi.fn(async (_request: AskClaudeRequest) =>
      reply([
        finding({ kind: 'missing-await', line: 12 }),
        finding({ kind: 'off-by-one', line: 13 }),
        finding({ kind: 'missing-await', line: 14, severity: 'P0', title: 'Charge never awaited' }),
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
    expect(ask.mock.calls[0]![0].system).toContain(
      'report them only as P0, and do not report a smaller problem of these kinds under another kind: missing-await.',
    );
    expect(result.inline.map((f) => [f.severity, f.kind])).toEqual([
      ['P0', 'missing-await'],
      ['P1', 'off-by-one'],
    ]);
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
      'Reject any finding below P0 that is really about one of them, whatever kind it is labelled.',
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
    expect(ask.mock.calls[0]![0].system).not.toContain('"criteria"');
    expect(result.criteria).toBeUndefined();
  });

  it('writes the code review section of the combined PR comment', () => {
    const section = reviewSection({
      open: [
        { ...finding({ severity: 'P0' }), inline: true, commentId: 9, earlier: false },
        { ...finding(), inline: false, earlier: false },
      ],
      confidence: 1,
      confidenceReason: 'a P0 is open',
      criteria: [
        { id: 'AC1', touched: true, note: 'adds the dialog' },
        { id: 'AC2', touched: false, note: '' },
      ],
      skipped: [],
      reviewedFiles: 2,
      prUrl: 'https://github.com/o/r/pull/8',
      reviewUrl: 'https://github.com/o/r/pull/8#pullrequestreview-1',
      sha: 'abcdef123',
    });
    expect(section).toContain('**Confidence 1/5** — a P0 is open');
    expect(section).toContain('**Findings** (2)');
    expect(section).toContain(
      '**Acceptance criteria in this diff**\n\n- ✓ AC1: adds the dialog\n- ✗ AC2',
    );
    expect(section).toContain('<sub>Reviewed commit abcdef1</sub>');
  });
});

describe('review overview and score', () => {
  const reviewAnswer = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      summary: 'Adds tax.',
      confidence: 4,
      confidenceReason: 'touches the cart total',
      files: [{ path: 'src/cart.js', change: 'Adds tax to the total.' }],
      findings: [],
      ...over,
    });
  const overviewAnswer = JSON.stringify({
    summary: 'Adds tax to the cart.',
    changes: [{ files: ['src/cart.js', 'src/new.js', 'b.ts'], description: 'Tax.' }],
    diagram: null,
  });
  /** A fake model keyed on the step (and the verifier's label). */
  const fakeAsk = (answers: { review?: string; verify?: string; overview?: string } = {}) =>
    vi.fn(async (request: AskClaudeRequest) => {
      if (request.step === 'overview') return answers.overview ?? overviewAnswer;
      if (request.label === 'verify')
        return (
          answers.verify ??
          JSON.stringify({ verdicts: [{ index: 0, confirmed: true, reason: 'ok' }] })
        );
      return answers.review ?? reviewAnswer();
    });
  const kinds = (ask: ReturnType<typeof fakeAsk>) =>
    ask.mock.calls.map(([request]) => (request.step === 'overview' ? 'overview' : request.label));

  it('makes one overview call after the verifier and returns its overview', async () => {
    const ask = fakeAsk({ review: reviewAnswer({ findings: [finding()] }) });
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'sonnet',
      verifyModel: 'haiku',
      repoDir: '/work/repo',
    });
    expect(kinds(ask)).toEqual(['review', 'verify', 'overview']);
    const overview = ask.mock.calls[2]![0];
    expect(overview).toMatchObject({ model: 'haiku', label: 'overview' });
    expect(overview.tools).toBeUndefined();
    expect(overview.cwd).toBeUndefined();
    expect(result.overview).toMatchObject({ source: 'model', summary: 'Adds tax to the cart.' });
    // The review body and the GitHub review keep this run's findings and part summaries.
    expect(result.summary).toBe('Adds tax.');
    expect(result.inline).toHaveLength(1);
    expect(result.open).toHaveLength(1);
    expect(result).toMatchObject({
      confidence: 3,
      confidenceReason: 'Capped by 1 open P1: Tax added twice',
    });
  });

  it('skips the overview at a two-call budget and falls back', async () => {
    const ask = fakeAsk({ review: reviewAnswer({ findings: [finding()] }) });
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'sonnet',
      verifyModel: 'haiku',
      repoDir: '.',
      maxCalls: 2,
    });
    expect(kinds(ask)).toEqual(['review', 'verify']);
    expect(result.overview).toMatchObject({ source: 'fallback', summary: 'Adds tax.' });
    expect(result.overview!.changes).toContainEqual({
      files: ['src/cart.js'],
      description: 'Adds tax to the total.',
    });
    expect(result.confidenceReason).toBeTruthy();
  });

  it('falls back when the overview answer is invalid twice', async () => {
    const ask = fakeAsk({ overview: 'not json' });
    const log = vi.fn();
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      repoDir: '.',
      log,
    });
    expect(kinds(ask)).toEqual(['review', 'overview', 'overview']);
    expect(result.overview).toMatchObject({ source: 'fallback' });
    expect(result).toMatchObject({ confidence: 4, confidenceReason: 'touches the cart total' });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^overview skipped: /));
  });

  it('keeps an earlier P0 on an unchanged file in open and caps confidence at 2', async () => {
    const first = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask: fakeAsk(),
      model: 'm',
      repoDir: '.',
    });
    const { 'src/cart.js': _cart, ...others } = first.fileHashes;
    const ask = fakeAsk({ review: reviewAnswer({ confidence: 5, confidenceReason: 'fine' }) });
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      repoDir: '.',
      previous: {
        fileHashes: others,
        findings: [
          {
            path: 'src/new.js',
            line: 1,
            title: 'Crashes on load',
            severity: 'P0',
            kind: 'logic-error',
            body: 'Throws.',
            inline: true,
            commentId: 7,
          },
        ],
      },
    });
    expect(result.files.map((f) => f.path)).toEqual(['src/cart.js']);
    expect(result.inline).toEqual([]);
    expect(result.open).toMatchObject([
      { path: 'src/new.js', severity: 'P0', earlier: true, commentId: 7 },
    ]);
    expect(result.confidence).toBe(2);
    expect(result.confidenceReason).toBe('Capped by 1 open P0: Crashes on load');
  });

  it('reuses previous notes for unchanged files', async () => {
    const first = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask: fakeAsk(),
      model: 'm',
      repoDir: '.',
    });
    const { 'src/cart.js': _cart, ...others } = first.fileHashes;
    const ask = fakeAsk({ overview: 'not json' });
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      repoDir: '.',
      previous: {
        fileHashes: others,
        overview: {
          files: {
            'src/new.js': 'Adds two constants.',
            'src/cart.js': 'Old note.',
            'gone.js': 'x',
          },
        },
      },
    });
    expect(result.overview!.files).toEqual({
      'src/new.js': 'Adds two constants.',
      'src/cart.js': 'Adds tax to the total.',
    });
    const prompt = ask.mock.calls.find(([r]) => r.step === 'overview')![0].prompt;
    expect(prompt).toContain('src/new.js (added, +2/-0): Adds two constants.');
    expect(result.overview!.changes).toContainEqual({
      files: ['src/new.js'],
      description: 'Adds two constants.',
    });
    // An unchanged file the last review left no note for says so, without storing that as a note.
    expect(prompt).toContain('b.ts (renamed, +1/-1): unchanged since the last review');
    expect(result.overview!.changes).toContainEqual({
      files: ['b.ts'],
      description: 'unchanged since the last review',
    });
  });

  it('stores no diagram on a trivial PR even when the model draws one', async () => {
    const ask = fakeAsk({
      overview: JSON.stringify({
        summary: 'Adds tax.',
        changes: [],
        diagram: { type: 'flowchart', title: 'Flow', source: 'flowchart TD\n  A --> B' },
      }),
    });
    const result = await reviewDiff({ diff: DIFF, title: 't', ask, model: 'm', repoDir: '.' });
    expect(result.overview).toMatchObject({ source: 'model', diagram: null });
  });

  it('logs a diagram it dropped as unsafe', async () => {
    const ask = fakeAsk({
      overview: JSON.stringify({
        summary: 'Adds tax.',
        changes: [],
        diagram: { type: 'flowchart', title: 'Flow', source: 'flowchart TD\n  click A href "x"' },
      }),
    });
    const log = vi.fn();
    await reviewDiff({ diff: DIFF, title: 't', ask, model: 'm', repoDir: '.', log });
    expect(log).toHaveBeenCalledWith('overview diagram dropped');
  });

  it('stores the open findings in the overview, without comment ids', async () => {
    const ask = fakeAsk({ review: reviewAnswer({ findings: [finding()] }) });
    const result = await reviewDiff({ diff: DIFF, title: 't', ask, model: 'm', repoDir: '.' });
    expect(result.overview!.open).toEqual([
      {
        path: 'src/cart.js',
        line: 12,
        severity: 'P1',
        kind: 'logic-error',
        title: 'Tax added twice',
        body: 'checkout.js adds tax again.',
        inline: true,
      },
    ]);
    const fallback = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask: fakeAsk({ review: reviewAnswer({ findings: [finding()] }), overview: 'x' }),
      model: 'm',
      repoDir: '.',
    });
    expect(fallback.overview).toMatchObject({
      source: 'fallback',
      open: [{ title: 'Tax added twice' }],
    });
  });

  /** A first review with this one finding, and what a second one needs to know of it. */
  const firstReview = async (found: Finding, changedPath: string) => {
    const first = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask: fakeAsk({ review: reviewAnswer({ findings: [found] }) }),
      model: 'm',
      repoDir: '.',
    });
    const { [changedPath]: _changed, ...fileHashes } = first.fileHashes;
    const findings = [{ ...found, inline: true, commentId: 7 }];
    return { fileHashes, findings, overview: first.overview! };
  };
  const quiet = reviewAnswer({ confidence: 5, confidenceReason: 'fine' });
  const earlierVerdict = (fixed: boolean) =>
    JSON.stringify({ verdicts: [], earlier: [{ index: 0, fixed, reason: 'read the code' }] });

  it('keeps a finding open, and the score down, when a re-review just does not mention it', async () => {
    const ask = fakeAsk({ review: quiet, verify: earlierVerdict(false) });
    const again = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
      previous: await firstReview(finding(), 'src/cart.js'),
    });
    expect(ask.mock.calls[1]![0].prompt).toContain('0. [P1] src/cart.js:12: Tax added twice');
    expect(ask.mock.calls[1]![0].prompt).toContain('### src/cart.js');
    expect(again.open).toMatchObject([{ title: 'Tax added twice', commentId: 7, earlier: true }]);
    expect(again.confidence).toBe(3);
    expect(again.fixed).toBe(0);
  });

  it('closes a finding once the verifier sees the fix', async () => {
    const again = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask: fakeAsk({ review: quiet, verify: earlierVerdict(true) }),
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
      previous: await firstReview(finding(), 'src/cart.js'),
    });
    expect(again).toMatchObject({ open: [], confidence: 5, fixed: 1 });
  });

  it.each([
    ['there is no call left to check it', { maxCalls: 1, verify: earlierVerdict(true) }],
    ['the verifier says nothing about it', { verify: JSON.stringify({ verdicts: [] }) }],
    ['the verifier answers nonsense', { verify: 'no idea' }],
  ])('keeps an earlier finding open when %s', async (_why, { verify, ...limits }) => {
    const again = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask: fakeAsk({ review: quiet, verify }),
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
      previous: await firstReview(finding(), 'src/cart.js'),
      ...limits,
    });
    expect(again.open).toMatchObject([{ title: 'Tax added twice' }]);
  });

  it('asks again for missing verdicts, then lists what is still unchecked outside the diff', async () => {
    const ask = fakeAsk({
      review: reviewAnswer({ findings: [finding(), finding({ line: 11, title: 'Rounding' })] }),
      verify: JSON.stringify({ verdicts: [{ index: 0, confirmed: true, reason: 'ok' }] }),
    });
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
    });
    expect(kinds(ask)).toEqual(['review', 'verify', 'verify (retry)', 'overview']);
    expect(result.inline.map((f) => f.title)).toEqual(['Tax added twice']);
    expect(result.general).toMatchObject([{ title: 'Rounding', unverified: true }]);
    const body = reviewBody({ ...result, reviewedFiles: 3, sha: 'abcdef1' });
    expect(body).toContain('(`src/cart.js:11`, not verified)');
  });

  it('keeps the findings, unverified, when the verifier fails', async () => {
    const ask = vi.fn(async (request: AskClaudeRequest) => {
      if (request.label === 'verify') throw new Error('timed out');
      return request.step === 'overview' ? overviewAnswer : reviewAnswer({ findings: [finding()] });
    });
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
    });
    expect(result).toMatchObject({ inline: [], general: [{ unverified: true }], rejected: 0 });
  });

  describe('a part that fails', () => {
    /** One part per file; `src/new.js`'s part fails the first `times` times. */
    const partly = async (times: number, maxCalls?: number) => {
      const files = gateFiles(parseDiff(DIFF)).files;
      let left = times;
      const ask = vi.fn(async (request: AskClaudeRequest) => {
        if (request.step === 'overview') return overviewAnswer;
        if (request.prompt.includes('### src/new.js') && left-- > 0) throw new Error('timed out');
        return reviewAnswer({
          findings: request.prompt.includes('### src/cart.js') ? [finding()] : [],
        });
      });
      const result = await reviewDiff({
        diff: DIFF,
        title: 't',
        ask,
        model: 'm',
        repoDir: '.',
        maxChunkChars: Math.max(...files.map((file) => file.numbered.length)),
        ...(maxCalls && { maxCalls }),
      });
      return { ask, result };
    };

    it('is tried once more', async () => {
      const { ask, result } = await partly(1);
      expect(ask.mock.calls.filter(([r]) => r.step === 'review')).toHaveLength(3);
      expect(result.files).toHaveLength(3);
      expect(result.skipped.map((file) => file.path)).not.toContain('src/new.js');
    });

    it('does not lose the other parts, and is left for the next review', async () => {
      const { result } = await partly(9);
      expect(result.inline.map((f) => f.title)).toEqual(['Tax added twice']);
      expect(result.skipped).toContainEqual({
        path: 'src/new.js',
        reason: 'its part of the review failed',
      });
      expect(result.fileHashes).not.toHaveProperty(['src/new.js']);
      expect(result.fileHashes).toHaveProperty(['src/cart.js']);
    });

    it('is not retried past the call budget', async () => {
      const { ask } = await partly(9, 2);
      expect(ask).toHaveBeenCalledTimes(2);
    });

    it('fails the review only when no part worked', async () => {
      const ask = vi.fn(async () => Promise.reject(new Error('Claude is down')));
      await expect(
        reviewDiff({ diff: DIFF, title: 't', ask, model: 'm', repoDir: '.' }),
      ).rejects.toThrow('Claude is down');
      expect(ask).toHaveBeenCalledOnce();
    });
  });

  it('reviews a file over the chunk limit in pieces, and remembers it only when all were read', async () => {
    const lines = Array.from({ length: 40 }, (_, i) => `+const value${i} = ${i};`);
    const diff = [
      'diff --git a/src/big.ts b/src/big.ts',
      '--- a/src/big.ts',
      '+++ b/src/big.ts',
      '@@ -0,0 +1,40 @@',
      ...lines,
      '',
    ].join('\n');
    const run = async (maxCalls: number) => {
      const ask = fakeAsk({ review: quiet });
      const options = { diff, title: 't', ask, model: 'm', repoDir: '.', maxChunkChars: 500 };
      return { ask, result: await reviewDiff({ ...options, maxCalls }) };
    };
    const all = await run(10);
    const prompts = all.ask.mock.calls.filter(([r]) => r.step === 'review').map(([r]) => r.prompt);
    expect(prompts.length).toBeGreaterThan(1);
    for (const line of lines) expect(prompts.join('\n')).toContain(line.slice(1));
    expect(all.result.files).toHaveLength(1);
    expect(all.result.skipped).toEqual([]);
    expect(all.result.fileHashes).toHaveProperty(['src/big.ts']);

    const cut = await run(1);
    expect(cut.result.skipped).toEqual([
      { path: 'src/big.ts', reason: "only partly reviewed: over this review's call budget" },
    ]);
    expect(cut.result.fileHashes).toEqual({});
  });

  it('does not bring back a resolved finding when a later push changes another file', async () => {
    const p0 = finding({ severity: 'P0', title: 'Crash' });
    const posted = (result: { inline: Finding[]; general: Finding[] }) => [
      ...result.inline.map((f) => ({ ...f, inline: true, commentId: 7 })),
      ...result.general.map((f) => ({ ...f, inline: false })),
    ];
    // Review 1: a P0 on src/cart.js.
    const first = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask: fakeAsk({ review: reviewAnswer({ findings: [p0] }) }),
      model: 'm',
      repoDir: '.',
    });
    expect(first.confidence).toBe(2);
    // Push 2 changes src/cart.js, and the verifier sees the P0 fixed.
    const { 'src/cart.js': _cart, ...notCart } = first.fileHashes;
    const second = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask: fakeAsk({ review: quiet, verify: earlierVerdict(true) }),
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
      previous: { fileHashes: notCart, findings: posted(first), overview: first.overview },
    });
    expect(second.open).toEqual([]);
    // Push 3 changes only src/new.js: the review-1 P0 stays resolved.
    const { 'src/new.js': _new, ...notNew } = second.fileHashes;
    const third = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask: fakeAsk({ review: reviewAnswer({ confidence: 5, confidenceReason: 'fine' }) }),
      model: 'm',
      repoDir: '.',
      previous: { fileHashes: notNew, findings: posted(first), overview: second.overview },
    });
    expect(third.unchanged).toContain('src/cart.js');
    expect(third.open).toEqual([]);
    expect(third.confidence).toBe(5);
  });

  it('keeps a finding open on a file skipped this run, but not on a deleted one', async () => {
    const p0 = finding({ severity: 'P0', title: 'Crash' });
    const first = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask: fakeAsk({ review: reviewAnswer({ findings: [p0] }) }),
      model: 'm',
      repoDir: '.',
    });
    const gone = { ...first.overview!.open![0]!, path: 'old.js', line: 1, title: 'Gone' };
    // src/cart.js and src/new.js changed, but one line of src/cart.js alone is over the limit.
    const long = DIFF.replace('sum * 0.2', `sum * 0.2 // ${'x'.repeat(300)}`);
    const { 'src/cart.js': _cart, 'src/new.js': _new, ...others } = first.fileHashes;
    const second = await reviewDiff({
      diff: long,
      title: 't',
      ask: fakeAsk({ review: reviewAnswer({ confidence: 5, confidenceReason: 'fine' }) }),
      model: 'm',
      repoDir: '.',
      maxChunkChars: 300,
      previous: {
        fileHashes: others,
        findings: [{ ...p0, inline: true, commentId: 7 }],
        overview: { ...first.overview!, open: [...first.overview!.open!, gone] },
      },
    });
    expect(second.fileHashes).not.toHaveProperty(['src/cart.js']);
    expect(second.skipped).toContainEqual({
      path: 'src/cart.js',
      reason: 'only partly reviewed: too large to review in one pass',
    });
    expect(second.open).toMatchObject([{ path: 'src/cart.js', title: 'Crash', commentId: 7 }]);
    expect(second.confidence).toBe(2);
    expect(second.overview!.open!.map((f) => f.title)).toEqual(['Crash']);
  });

  it('lists only the stored open findings on a re-request with nothing new', async () => {
    const first = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask: fakeAsk(),
      model: 'm',
      repoDir: '.',
    });
    const ask = fakeAsk();
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      repoDir: '.',
      previous: {
        fileHashes: first.fileHashes,
        findings: [
          { path: 'src/cart.js', line: 12, title: 'Resolved', severity: 'P0' },
          { path: 'src/new.js', line: 1, title: 'Still there', severity: 'P1', commentId: 3 },
        ],
        overview: {
          files: {},
          open: [
            {
              path: 'src/new.js',
              line: 1,
              severity: 'P1',
              kind: 'other',
              title: 'Still there',
              body: 'b',
              inline: true,
            },
          ],
        },
      },
    });
    expect(ask).not.toHaveBeenCalled();
    expect(result.open).toMatchObject([{ title: 'Still there', commentId: 3, earlier: true }]);
  });

  it('asks for no diagram on a trivial PR', async () => {
    const ask = fakeAsk();
    await reviewDiff({ diff: DIFF, title: 't', ask, model: 'm', repoDir: '.' });
    const prompt = ask.mock.calls.find(([r]) => r.step === 'overview')![0].prompt;
    expect(prompt).toContain('Always return "diagram": null for this PR.');
  });
});
