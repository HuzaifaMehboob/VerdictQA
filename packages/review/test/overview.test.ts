import { describe, expect, it } from 'vitest';
import {
  fallbackOverview,
  isTrivial,
  OVERVIEW_DIFF_CHARS,
  OverviewAnswerError,
  overviewPrompt,
  parseOverview,
  sanitizeDiagram,
  withNotes,
} from '../src';
import type { DiffFile } from '../src';

const file = (over: Partial<DiffFile> = {}): DiffFile => ({
  path: 'a.ts',
  status: 'modified',
  binary: false,
  commentable: new Set([1]),
  additions: 1,
  deletions: 0,
  numbered: '@@ -1 +1 @@\n+1|x',
  ...over,
});

const sequence = [
  'sequenceDiagram',
  '  participant A',
  '  participant B',
  '  A->>B: call',
  '  B-->>A: reply',
].join('\n');

describe('sanitizeDiagram', () => {
  const ok = (source: string, title = 'Flow') =>
    sanitizeDiagram({ type: 'flowchart', title, source });

  it('accepts a sequenceDiagram and a flowchart', () => {
    expect(
      sanitizeDiagram({ type: 'sequenceDiagram', title: ' Calls ', source: sequence }),
    ).toEqual({
      type: 'sequenceDiagram',
      title: 'Calls',
      source: sequence,
    });
    expect(ok('flowchart LR\n  A --> B')).not.toBeNull();
  });

  it('rejects unsafe or malformed diagrams', () => {
    expect(ok('graph TD\n  A --> B')).toBeNull();
    expect(ok('flowchart TD\n  A --> B\n  click A href "x"')).toBeNull();
    expect(ok('flowchart TD\n  A --> B\n  <script>alert(1)</script>')).toBeNull();
    expect(ok('flowchart TD\n  A["`x`"] --> B')).toBeNull();
    expect(ok('flowchart TD\n  A --> B\n  %%{init: {}}%%')).toBeNull();
    expect(ok('flowchart TD\n' + Array(60).fill('  A --> B').join('\n'))).toBeNull();
    expect(ok('flowchart TD\n  A --> ' + 'B'.repeat(4000))).toBeNull();
    expect(ok('flowchart TD\n  A --> B', '')).toBeNull();
    expect(sanitizeDiagram(null)).toBeNull();
  });

  it('caps the title at 80 characters', () => {
    expect(ok('flowchart TD\n  A --> B', 'x'.repeat(100))?.title).toHaveLength(80);
  });
});

describe('parseOverview', () => {
  it('removes unknown paths and adds uncovered files as rows', () => {
    const answer = JSON.stringify({
      summary: 'Does a thing',
      changes: [
        { files: ['a.ts', 'ghost.ts'], description: 'Edits a' },
        { files: ['ghost.ts'], description: 'nothing real' },
      ],
      diagram: { type: 'flowchart', title: 'T', source: 'graph TD\n A-->B' },
    });
    const result = parseOverview(answer, ['a.ts', 'b.ts']);
    expect(result.summary).toBe('Does a thing');
    expect(result.changes).toEqual([
      { files: ['a.ts'], description: 'Edits a' },
      { files: ['b.ts'], description: '' },
    ]);
    expect(result.diagram).toBeNull();
  });

  it('throws OverviewAnswerError without a summary or JSON', () => {
    expect(() => parseOverview('{"changes":[]}', ['a.ts'])).toThrow(OverviewAnswerError);
    expect(() => parseOverview('nope', ['a.ts'])).toThrow(OverviewAnswerError);
  });

  it('accepts an answer without changes, listing every file', () => {
    const result = parseOverview('{"summary":"Does a thing"}', ['a.ts']);
    expect(result.changes).toEqual([{ files: ['a.ts'], description: '' }]);
  });

  it('says when it dropped an unsafe diagram, not when there was none', () => {
    const unsafe = JSON.stringify({
      summary: 's',
      changes: [],
      diagram: { type: 'flowchart', title: 'T', source: 'flowchart TD\n  click A href "x"' },
    });
    expect(parseOverview(unsafe, []).diagramDropped).toBe(true);
    expect(parseOverview('{"summary":"s","diagram":null}', []).diagramDropped).toBe(false);
  });
});

describe('isTrivial', () => {
  const many = (n: number, lines: number) =>
    Array.from({ length: n }, (_, i) =>
      file({ path: `f${i}.ts`, additions: lines / n, deletions: 0 }),
    );
  it('is true under 3 files or under 40 lines', () => {
    expect(isTrivial(many(2, 500))).toBe(true);
    expect(isTrivial(many(5, 39))).toBe(true);
  });
  it('is false for 3 files and 40 lines', () => {
    expect(isTrivial([...many(2, 20), file({ path: 'z.ts', additions: 10, deletions: 10 })])).toBe(
      false,
    );
  });
});

describe('fallbackOverview and withNotes', () => {
  const files = [
    { path: 'a.ts', status: 'modified' },
    { path: 'b.ts', status: 'added' },
  ];
  it('uses notes, then status', () => {
    const result = fallbackOverview({
      partSummaries: ['One', 'Two'],
      fileNotes: { 'a.ts': 'Reworked' },
      files,
    });
    expect(result).toEqual({
      source: 'fallback',
      summary: '- One\n- Two',
      changes: [
        { files: ['a.ts'], description: 'Reworked' },
        { files: ['b.ts'], description: 'added' },
      ],
      diagram: null,
      files: { 'a.ts': 'Reworked' },
    });
    expect(fallbackOverview({ partSummaries: ['One'], fileNotes: {}, files }).summary).toBe('One');
  });

  it('fills empty descriptions from notes or status', () => {
    const result = withNotes(
      {
        summary: 's',
        changes: [
          { files: ['a.ts'], description: '' },
          { files: ['b.ts'], description: 'Kept' },
        ],
        diagram: null,
      },
      { 'a.ts': 'Note' },
      files,
    );
    expect(result.source).toBe('model');
    expect(result.changes.map((c) => c.description)).toEqual(['Note', 'Kept']);
    expect(result.files).toEqual({ 'a.ts': 'Note' });
  });
});

describe('overviewPrompt', () => {
  const base = {
    title: 'T',
    files: [{ path: 'a.ts', status: 'modified', additions: 1, deletions: 0 }],
    partSummaries: ['s'],
    fileNotes: {},
    findings: [],
  };
  it('trims the diff to the budget and asks for diagram null when not allowed', () => {
    const big = file({ numbered: 'x'.repeat(OVERVIEW_DIFF_CHARS * 2) });
    const prompt = overviewPrompt({ ...base, diffFiles: [big], allowDiagram: false });
    expect(prompt.length).toBeLessThan(OVERVIEW_DIFF_CHARS + 5000);
    expect(prompt).toContain('"diagram": null');
    const withDiagram = overviewPrompt({ ...base, diffFiles: [file()], allowDiagram: true });
    expect(withDiagram).toContain('sequenceDiagram');
  });
});
