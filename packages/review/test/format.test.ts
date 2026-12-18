import { describe, expect, it } from 'vitest';
import {
  actionsBlock,
  levelLine,
  reviewBody,
  reviewSection,
  statusRegion,
  untickActions,
} from '../src';
import type { LevelInfo, OpenFinding, StoredOverview } from '../src';

const base: LevelInfo = { level: 'medium', source: 'auto', reasons: [], notes: [] };

describe('levelLine', () => {
  it('shows the auto reasons but not the risk score', () => {
    expect(levelLine({ ...base, score: 2, reasons: ['changes code in 1 file'] })).toBe(
      'Level **Medium** · auto: changes code in 1 file',
    );
    expect(levelLine({ ...base, level: 'low', score: -3, reasons: ['only docs'] })).toBe(
      'Level **Low** · auto: only docs',
    );
  });

  it('keeps auto simple without a score', () => {
    expect(levelLine({ ...base, reasons: ['a', 'b'] })).toBe('Level **Medium** · auto: a; b');
    expect(levelLine(base)).toBe('Level **Medium** · auto');
  });

  it('names a capped request and its note', () => {
    expect(
      levelLine({
        ...base,
        source: 'label+capped',
        requested: 'high',
        notes: ['capped at the repo maximum'],
      }),
    ).toBe('Level **Medium** · requested **High** via label · capped at the repo maximum');
  });

  it('says a kept request without repeating the level', () => {
    expect(levelLine({ ...base, level: 'high', source: 'comment', requested: 'high' })).toBe(
      'Level **High** · requested via comment',
    );
  });

  it('explains the repo level', () => {
    expect(levelLine({ ...base, source: 'repo' })).toBe(
      'Level **Medium** · the repo maximum (auto level is off)',
    );
  });

  it('does not ping anyone from a reason', () => {
    const line = levelLine({ ...base, score: 3, reasons: ['touches @octo/x.ts (high path rule)'] });
    expect(line).toContain('@​octo');
  });
});

describe('level in the posted text', () => {
  const level: LevelInfo = { ...base, score: 1, reasons: ['r'] };
  const line = levelLine(level);
  const body = {
    summary: '',
    inline: [],
    general: [],
    skipped: [],
    reviewedFiles: 1,
    sha: 'abcdef123',
  };

  it('puts the line under the review heading', () => {
    expect(reviewBody({ ...body, level })).toContain(`### VerdictQA code review\n\n${line}\n\n`);
    expect(reviewBody({ ...body, level: undefined })).toBe(reviewBody(body));
  });

  it('puts the line under the section heading', () => {
    expect(reviewSection({ ...section, level })).toContain(`### Code review\n\n${line}\n\n`);
    expect(reviewSection({ ...section, level })).not.toBe(reviewSection(section));
    expect(reviewSection(section)).not.toContain('Level **');
  });
});

const section = {
  open: [] as OpenFinding[],
  skipped: [],
  reviewedFiles: 3,
  prUrl: 'https://github.com/o/r/pull/8',
  reviewUrl: 'https://github.com/o/r/pull/8#pullrequestreview-1',
  sha: 'abcdef123',
};
const open = (over: Partial<OpenFinding> = {}): OpenFinding => ({
  severity: 'P1',
  kind: 'logic-error',
  path: 'src/a.ts',
  line: 42,
  title: 'Bad thing',
  body: 'b',
  inline: true,
  earlier: false,
  ...over,
});
const overview = (over: Partial<StoredOverview> = {}): StoredOverview => ({
  source: 'model',
  summary: 'Adds tax.',
  changes: [{ files: ['src/a.ts', 'src/b.ts'], description: 'Tax.' }],
  diagram: null,
  files: {},
  ...over,
});

describe('reviewSection', () => {
  it('links an inline finding to its comment', () => {
    const text = reviewSection({
      ...section,
      open: [open({ commentId: 77 }), open({ line: 9, title: 'No id' })],
    });
    expect(text).toContain('**Findings** (2)');
    expect(text).toContain(
      '- P1 · Bad thing · [`src/a.ts:42`](https://github.com/o/r/pull/8#discussion_r77)',
    );
    expect(text).toContain('- P1 · No id · `src/a.ts:9`\n');
  });

  it('marks non-inline and earlier findings', () => {
    const text = reviewSection({
      ...section,
      open: [
        open({ severity: 'P2', inline: false, line: 10, title: 'Small' }),
        open({ commentId: 5, earlier: true, title: 'Old' }),
      ],
    });
    expect(text).toContain('- P2 · Small · `src/a.ts:10` (not inline)');
    expect(text).toContain(
      '- P1 · Old · [`src/a.ts:42`](https://github.com/o/r/pull/8#discussion_r5) · earlier commit',
    );
  });

  it('says what was checked on a clean PR', () => {
    const text = reviewSection({ ...section, confidence: 5, confidenceReason: '' });
    expect(text).toContain('No problems found. Checked 3 files.');
    expect(text).not.toContain('**Findings**');
    expect(text).toContain('**Confidence 5/5**\n');
  });

  it('renders the Changes table and caps it at 30 rows', () => {
    const changes = Array.from({ length: 32 }, (_, i) => ({
      files: [`f${i}.ts`],
      description: `d${i}`,
    }));
    const text = reviewSection({ ...section, overview: overview({ changes }) });
    expect(text).toContain('| Files | What changed |\n| --- | --- |\n| `f0.ts` | d0 |');
    expect(text).toContain('| `f29.ts` | d29 |');
    expect(text).not.toContain('f30.ts');
    expect(text).toContain('…and 2 more files');
    const two = reviewSection({ ...section, overview: overview() });
    expect(two).toContain('| `src/a.ts`, `src/b.ts` | Tax. |');
    expect(two).not.toContain('more files');
  });

  it('renders the diagram in a collapsed mermaid block and omits it when null', () => {
    const diagram = {
      type: 'flowchart' as const,
      title: 'Flow',
      source: 'flowchart TD\n  A --> B',
    };
    const text = reviewSection({ ...section, overview: overview({ diagram }) });
    expect(text).toContain(
      '<details><summary>Diagram: Flow</summary>\n\n```mermaid\nflowchart TD\n  A --> B\n```\n\n</details>',
    );
    expect(reviewSection({ ...section, overview: overview() })).not.toContain('mermaid');
  });

  it('neutralizes mentions in summary, reason, change rows and diagram title', () => {
    const text = reviewSection({
      ...section,
      confidence: 3,
      confidenceReason: 'ask @bob',
      overview: overview({
        summary: 'hi @amy',
        changes: [{ files: ['a'], description: 'by @cy' }],
        diagram: { type: 'flowchart', title: '@dee', source: 'flowchart TD\n A --> B' },
      }),
    });
    for (const name of ['bob', 'amy', 'cy', 'dee']) {
      expect(text).toContain(`@\u200b${name}`);
      expect(text).not.toContain(`@${name}`);
    }
  });

  it('escapes pipes in change descriptions', () => {
    const text = reviewSection({
      ...section,
      overview: overview({ changes: [{ files: ['a'], description: 'a | b' }] }),
    });
    expect(text).toContain('| `a` | a \\| b |');
  });

  it('lists skipped files and ends with the review link', () => {
    const text = reviewSection({ ...section, skipped: [{ path: 'x.lock', reason: 'lockfile' }] });
    expect(text).toContain('<summary>Not reviewed: 1 file</summary>');
    expect(text).toContain('- `x.lock`: lockfile');
    // The Actions follow the link, after a blank line.
    expect(text.split('\n').at(-7)).toBe(
      '[see the review](https://github.com/o/r/pull/8#pullrequestreview-1) · <sub>Reviewed commit abcdef1</sub>',
    );
  });
});

describe('reviewBody rules note', () => {
  const body = {
    summary: '',
    inline: [],
    general: [],
    skipped: [],
    reviewedFiles: 1,
    sha: 'abcdef123',
  };
  const note = 'This PR changes the review rules; the rules from the base branch were used.';
  it('says when the PR changes the rules', () => {
    expect(reviewBody({ ...body, rulesChanged: true })).toContain(`<sub>${note}</sub>`);
    expect(reviewBody(body)).not.toContain(note);
  });
});

describe('reviewBody confidence reason', () => {
  const body = {
    summary: '',
    inline: [],
    general: [],
    skipped: [],
    reviewedFiles: 1,
    sha: 'abcdef123',
  };
  it('shows the confidence reason', () => {
    expect(reviewBody({ ...body, confidence: 3, confidenceReason: 'risky' })).toContain(
      'Confidence reason: risky',
    );
    expect(reviewBody({ ...body, confidence: 3, confidenceReason: '' })).not.toContain(
      'Confidence reason',
    );
  });
});

describe('review section status and actions', () => {
  it('starts with the reviewed status and ends with the four unticked boxes', () => {
    const body = reviewSection(section);
    expect(body.startsWith(statusRegion({ state: 'reviewed', sha: section.sha }))).toBe(true);
    expect(body.trimEnd().endsWith(actionsBlock())).toBe(true);
    expect(untickActions(body)).toBe(body);
  });

  it('uses the status it is given', () => {
    const body = reviewSection({ ...section, status: { state: 'queued', sha: 'abcdef123' } });
    expect(body.startsWith(statusRegion({ state: 'queued', sha: 'abcdef123' }))).toBe(true);
  });
});
