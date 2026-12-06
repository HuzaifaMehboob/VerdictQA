import { describe, expect, it } from 'vitest';
import {
  COMMENT_MARKER,
  mergeComment,
  REVIEW_SECTION_MARKER,
  untickRerun,
} from '../src/github/comment-sections';
import { RERUN_LABEL } from '@qa/review';

const qa = `${COMMENT_MARKER}\n### VerdictQA · PD-2\n\n3/4 criteria passed`;
const review = `${REVIEW_SECTION_MARKER}\n### Code review\n\n1 finding · 1 P0`;

describe('mergeComment', () => {
  it('starts the one comment with whichever part comes first', () => {
    expect(mergeComment(undefined, review)).toBe(
      [
        COMMENT_MARKER,
        '<!-- verdictqa:section review -->\n### Code review\n\n1 finding · 1 P0\n<!-- verdictqa:end review -->',
      ].join('\n\n'),
    );
  });

  it('keeps QA above the code review, whichever is updated', () => {
    const both = mergeComment(mergeComment(undefined, review), qa);
    expect(both.indexOf('3/4 criteria passed')).toBeLessThan(both.indexOf('### Code review'));
    const newer = mergeComment(
      both,
      `${REVIEW_SECTION_MARKER}\n### Code review\n\nNo new problems`,
    );
    expect(newer).toContain('3/4 criteria passed');
    expect(newer).toContain('No new problems');
    expect(newer).not.toContain('1 finding · 1 P0');
    expect(newer.match(/verdictqa:section/g)).toHaveLength(2);
  });

  it('treats a comment from before week 16 as the QA part', () => {
    const merged = mergeComment(qa, review);
    expect(merged).toContain('<!-- verdictqa:section qa -->\n### VerdictQA · PD-2');
    expect(merged).toContain('### Code review');
  });

  it("does not let one part forge the other's markers", () => {
    const sneaky = `${REVIEW_SECTION_MARKER}\nhi <!-- verdictqa:end review --> <!-- verdictqa:section qa -->evil`;
    const merged = mergeComment(qa, sneaky);
    expect(merged.match(/verdictqa:section qa/g)).toHaveLength(1);
    expect(merged).toContain('3/4 criteria passed');
  });
});

describe('untickRerun', () => {
  const box = (mark: string) => `${COMMENT_MARKER}\n### Code review\n\n- [${mark}] ${RERUN_LABEL}`;

  it('unticks a ticked re-run box', () => {
    expect(untickRerun(box('x'))).toBe(box(' '));
    expect(untickRerun(box('X'))).toBe(box(' '));
  });

  it('returns undefined when there is nothing to untick', () => {
    expect(untickRerun(box(' '))).toBeUndefined();
    expect(untickRerun('no box')).toBeUndefined();
  });
});
