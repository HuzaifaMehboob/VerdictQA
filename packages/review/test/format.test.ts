import { describe, expect, it } from 'vitest';
import { levelLine, reviewBody, reviewSection } from '../src';
import type { LevelInfo } from '../src';

const base: LevelInfo = { level: 'medium', source: 'auto', reasons: [], notes: [] };

describe('levelLine', () => {
  it('shows the auto score and reasons', () => {
    expect(levelLine({ ...base, score: 2, reasons: ['changes code in 1 file'] })).toBe(
      'Level **Medium** · auto, score 2: changes code in 1 file',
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
    expect(line).not.toMatch(/@(?=octo)/);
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
    const section = { inline: [], general: [], reviewUrl: 'https://x/y', sha: 'abcdef123' };
    expect(reviewSection({ ...section, level })).toContain(`### Code review\n\n${line}\n\n`);
    expect(reviewSection({ ...section, level })).not.toBe(reviewSection(section));
    expect(reviewSection(section)).not.toContain('Level **');
  });
});
