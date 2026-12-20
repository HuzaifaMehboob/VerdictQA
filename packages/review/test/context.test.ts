import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ContextSource, SymbolRecord } from '@qa/context';
import type { AskClaudeRequest, ProcessRunner } from '@qa/engine';
import { describe, expect, it, vi } from 'vitest';
import { citedCode, planContextParts, splitLargeFile, touchedRanges } from '../src/context';
import { parseDiff } from '../src/diff';
import { gitCodeSearch, gitHistory, gitRepoReader } from '../src/git-source';
import { reviewDiff } from '../src/review';

const DIFF = [
  'diff --git a/src/pricing.ts b/src/pricing.ts',
  '--- a/src/pricing.ts',
  '+++ b/src/pricing.ts',
  '@@ -1,3 +1,3 @@',
  '-export function total(items: number[]) {',
  '+export function total(items: number[], tax: number) {',
  '   return items.length;',
  ' }',
  '@@ -20,2 +20,3 @@',
  ' const a = 1;',
  '+const b = 2;',
  ' const c = 3;',
].join('\n');

const symbol = (signature: string): SymbolRecord => ({
  id: 'src/pricing.ts#function:total',
  path: 'src/pricing.ts',
  name: 'total',
  qualifiedName: 'total',
  kind: 'function',
  exported: true,
  signature,
  span: { startLine: 1, startCol: 0, endLine: 3, endCol: 1 },
  indexer: 'test',
  indexerVersion: '0',
  confidence: 'exact',
});

/** A source where `total` changed signature and `src/cart.ts` calls it. */
function fakeSource(): ContextSource {
  return {
    outline: async (rev, file) =>
      file === 'src/pricing.ts'
        ? {
            path: file,
            symbols: [
              symbol(
                rev === 'base'
                  ? 'function total(items: number[])'
                  : 'function total(items: number[], tax: number)',
              ),
            ],
            imports: [],
          }
        : null,
    references: async () => [
      {
        path: 'src/cart.ts',
        range: { start: 4, end: 6 },
        text: 'checkout() {\n  total(items);\n}',
      },
    ],
    tests: async () => [],
    snippet: async (_rev, file, range) => ({ path: file, range, text: `code of ${file}` }),
  };
}

const options = (source = fakeSource()) => ({
  source,
  maxTokens: 10_000,
  callersPerSymbol: 2,
  testsPerSymbol: 1,
});

describe('touchedRanges', () => {
  it('lists the added lines and where removed lines were, as ranges', () => {
    expect(touchedRanges(parseDiff(DIFF)[0]!)).toEqual([
      { start: 1, end: 1 },
      { start: 21, end: 21 },
    ]);
  });
});

describe('splitLargeFile', () => {
  it('keeps a small file whole and cuts a large one at a hunk boundary', () => {
    const file = parseDiff(DIFF)[0]!;
    expect(splitLargeFile(file, 10_000)).toEqual([file]);
    const pieces = splitLargeFile(file, 150);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every((piece) => piece.path === file.path)).toBe(true);
    expect(pieces.map((piece) => piece.numbered).join('\n')).toBe(file.numbered);
    expect(pieces.at(-1)!.numbered.startsWith('@@ -20,2 +20,3 @@')).toBe(true);
  });
});

describe('planContextParts', () => {
  it('gives each part its packed context, with the changed signature and its caller', async () => {
    const { parts, report } = await planContextParts(parseDiff(DIFF), options(), 10_000);
    expect(parts).toHaveLength(1);
    expect(parts[0]!.context).toContain('src/pricing.ts#function:total: signature');
    expect(parts[0]!.context).toContain('--- src/cart.ts:4-6');
    expect(report.changedSymbols).toBe(1);
  });

  it('splits a file over the limit into pieces that share its context', async () => {
    const { parts } = await planContextParts(parseDiff(DIFF), options(), 120);
    expect(parts.length).toBeGreaterThan(1);
    expect(new Set(parts.map((part) => part.context)).size).toBe(1);
  });
});

describe('citedCode', () => {
  it('reads the lines each finding cites, cut to 40 lines', async () => {
    const source = fakeSource();
    const snippet = vi.spyOn(source, 'snippet');
    const finding = {
      path: 'src/pricing.ts',
      line: 1,
      severity: 'P1' as const,
      title: 't',
      body: 'b',
      kind: 'other' as const,
      evidence: [{ path: 'src/cart.ts', start: 1, end: 100 }],
    };
    const [text] = await citedCode([finding, { ...finding, evidence: undefined }], source);
    expect(text).toContain('--- src/cart.ts:1-40');
    expect(snippet).toHaveBeenCalledWith('head', 'src/cart.ts', { start: 1, end: 40 });
  });
});

describe('reviewDiff with the context pack', () => {
  it('puts the context in the prompt, asks for evidence, and shows the verifier the cited code', async () => {
    const reply = JSON.stringify({
      summary: 's',
      confidence: 3,
      findings: [
        {
          path: 'src/pricing.ts',
          line: 1,
          severity: 'P1',
          kind: 'other',
          title: 'Callers not updated',
          body: 'checkout() still calls total with one argument.',
          evidence: [{ path: 'src/cart.ts', start: 4, end: 6 }],
        },
      ],
    });
    const ask = vi
      .fn<(request: AskClaudeRequest) => Promise<string>>()
      .mockResolvedValueOnce(reply)
      .mockResolvedValueOnce(
        JSON.stringify({ verdicts: [{ index: 0, confirmed: true, reason: 'ok' }] }),
      );
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
      maxCalls: 2,
      context: options(),
    });
    const [review, verify] = ask.mock.calls.map(([request]) => request);
    expect(review!.prompt).toContain('<callers>');
    expect(review!.prompt.indexOf('<callers>')).toBeLessThan(
      review!.prompt.indexOf('### src/pricing.ts'),
    );
    expect(review!.system).toContain('"evidence"');
    expect(verify!.prompt).toContain('Code the reviewer cited:\n--- src/cart.ts:4-6');
    expect(result.context?.changedSymbols).toBe(1);
    expect(result.inline).toHaveLength(1);
  });

  it('puts the repo map in the system prompt when the source has one', async () => {
    const source = { ...fakeSource(), repoMap: async () => 'src/cart.ts: function checkout()' };
    const ask = vi.fn(async (_request: AskClaudeRequest) =>
      JSON.stringify({ summary: 's', confidence: 5, findings: [] }),
    );
    await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      repoDir: '.',
      context: { ...options(source), repoMapTokens: 500 },
    });
    expect(ask.mock.calls[0]![0].system).toContain('Repository map');
    expect(ask.mock.calls[0]![0].system).toContain('src/cart.ts: function checkout()');
    expect(ask.mock.calls[0]![0].prompt).not.toContain('Repository map');
  });

  it('adds co-change hints from the history to the system prompt', async () => {
    const commits = Array.from({ length: 4 }, () => ['src/pricing.ts', 'src/pricing.test.ts']);
    const ask = vi.fn(async (_request: AskClaudeRequest) =>
      JSON.stringify({ summary: 's', confidence: 5, findings: [] }),
    );
    await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      repoDir: '.',
      context: { ...options(), history: async () => commits },
    });
    expect(ask.mock.calls[0]![0].system).toContain(
      '- src/pricing.test.ts changed with src/pricing.ts in 4 of its last 4 commits, but is not in this PR',
    );
  });

  it('gives reviewer and verifier the graph MCP servers and tells the reviewer about the tools', async () => {
    const mcpServers = { 'verdictqa-index': { command: 'node', args: ['x.js'] } };
    const reply = JSON.stringify({
      summary: 's',
      confidence: 3,
      findings: [
        { path: 'src/pricing.ts', line: 1, severity: 'P1', kind: 'other', title: 't', body: 'b' },
      ],
    });
    const ask = vi
      .fn<(request: AskClaudeRequest) => Promise<string>>()
      .mockResolvedValueOnce(reply)
      .mockResolvedValueOnce(
        JSON.stringify({ verdicts: [{ index: 0, confirmed: true, reason: 'ok' }] }),
      );
    await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      verifyModel: 'v',
      repoDir: '.',
      maxCalls: 2,
      context: { ...options(), mcpServers },
    });
    const [review, verify] = ask.mock.calls.map(([request]) => request);
    expect(review!.mcpServers).toEqual(mcpServers);
    expect(verify!.mcpServers).toEqual(mcpServers);
    expect(review!.system).toContain('mcp__verdictqa-index__get_definition');
  });

  it('still reviews when the pack cannot read the code, and logs why', async () => {
    const broken = { ...fakeSource(), outline: () => Promise.reject(new Error('down')) };
    const ask = vi.fn(async () => JSON.stringify({ summary: 's', confidence: 5, findings: [] }));
    const log = vi.fn();
    const result = await reviewDiff({
      diff: DIFF,
      title: 't',
      ask,
      model: 'm',
      repoDir: '.',
      context: options(broken),
      log,
    });
    expect(result.files).toHaveLength(1);
    expect(result.context?.warnings[0]).toContain('down');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('context warning'));
  });
});

describe('git adapters', () => {
  it('reads the files each recent commit changed', async () => {
    const run = vi.fn<ProcessRunner>(async () => ({
      code: 0,
      stdout: '\0\n\na.ts\nb.ts\n\0\n\nc.ts\n',
      stderr: '',
    }));
    const commits = await gitHistory({ repoDir: '/r', baseSha: 'b', commits: 50, run });
    expect(commits).toEqual([['a.ts', 'b.ts'], ['c.ts']]);
    expect(run.mock.calls[0]![1]).toEqual([
      'log',
      '--no-renames',
      '--name-only',
      '--format=%x00',
      '-n',
      '50',
      'b',
    ]);
    const failed = vi.fn<ProcessRunner>(async () => ({ code: 128, stdout: '', stderr: 'shallow' }));
    expect(await gitHistory({ repoDir: '/r', baseSha: 'b', commits: 5, run: failed })).toEqual([]);
  });

  it('searches with git grep and parses path:line, skipping excluded files', async () => {
    const run = vi.fn<ProcessRunner>(async () => ({
      code: 0,
      stdout: 'src/a.ts:3:total(1)\nsrc/self.ts:9:total\nsrc/b.ts:12:x = total(2)\n',
      stderr: '',
    }));
    const hits = await gitCodeSearch({ repoDir: '/repo', run }).findWord('total', {
      limit: 5,
      exclude: ['src/self.ts'],
    });
    expect(hits).toEqual([
      { path: 'src/a.ts', line: 3 },
      { path: 'src/b.ts', line: 12 },
    ]);
    expect(run.mock.calls[0]![1]).toEqual([
      'grep',
      '-n',
      '-w',
      '-F',
      '-I',
      '--no-color',
      '--full-name',
      '-e',
      'total',
    ]);
  });

  it('reads head from the checkout, base with git show, and nothing outside the repo', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'qa-src-'));
    writeFileSync(path.join(dir, 'a.ts'), 'head text');
    const run = vi.fn<ProcessRunner>(async () => ({ code: 0, stdout: 'base text', stderr: '' }));
    const reader = gitRepoReader({ repoDir: dir, baseSha: 'b'.repeat(40), run });
    expect(await reader.readFile('head', 'a.ts')).toBe('head text');
    expect(await reader.readFile('base', 'a.ts')).toBe('base text');
    expect(run.mock.calls[0]![1]).toEqual(['show', `${'b'.repeat(40)}:a.ts`]);
    expect(await reader.readFile('head', '../../etc/passwd')).toBeNull();
    expect(await reader.readFile('head', 'missing.ts')).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });
});
