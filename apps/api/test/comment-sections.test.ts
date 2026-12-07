import { actionsBlock, statusLine, statusRegion, type ReviewStatus } from '@qa/review';
import { describe, expect, it } from 'vitest';
import {
  COMMENT_MARKER,
  mergeComment,
  REVIEW_SECTION_MARKER,
  withReviewStatus,
} from '../src/github/comment-sections';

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

describe('mergeComment status markers', () => {
  it('keeps its own status region but drops any extra markers', () => {
    const own = statusRegion({ state: 'queued', sha: 'abcdef1' });
    const merged = mergeComment(
      undefined,
      `${REVIEW_SECTION_MARKER}\n${own}\n\ntext <!-- verdictqa:status --> <!-- verdictqa:status-end -->`,
    );
    expect(merged.match(/<!-- verdictqa:status -->/g)).toHaveLength(1);
    expect(merged.match(/<!-- verdictqa:status-end -->/g)).toHaveLength(1);
    expect(merged).toContain(own);
  });
});

describe('withReviewStatus', () => {
  const sha = 'abcdef1234567';
  const running: ReviewStatus = { state: 'running', sha, step: 'Reviewing' };
  const reviewed: ReviewStatus = { state: 'reviewed', sha };
  const existing = mergeComment(mergeComment(undefined, qa), `${review}\n\n${actionsBlock()}`);

  it('creates the status and Actions only when there is no comment', () => {
    const body = withReviewStatus(undefined, running);
    expect(body).toBe(
      mergeComment(
        undefined,
        `${REVIEW_SECTION_MARKER}\n${statusRegion(running)}\n\n${actionsBlock()}`,
      ),
    );
    expect(body).not.toContain('verdictqa:section qa');
  });

  it('keeps the QA section and the review results while running', () => {
    const body = withReviewStatus(existing, running);
    expect(body).toContain('3/4 criteria passed');
    expect(body).toContain('1 finding · 1 P0');
    expect(body).toContain(statusLine(running));
    expect(body.indexOf('3/4 criteria passed')).toBeLessThan(body.indexOf(statusLine(running)));
  });

  it('adds a status to a comment that has a QA section only', () => {
    const body = withReviewStatus(mergeComment(undefined, qa), running);
    expect(body).toContain('3/4 criteria passed');
    expect(body).toContain(actionsBlock());
  });

  it('leaves ticked boxes on running and unticks them on a terminal status', () => {
    const ticked = existing.replace('[ ] Re-run at Low level', '[x] Re-run at Low level');
    expect(withReviewStatus(ticked, running)).toContain('[x] Re-run at Low level');
    const done = withReviewStatus(ticked, reviewed);
    expect(done).toContain('[ ] Re-run at Low level');
    expect(done).not.toMatch(/\[x\]/i);
  });

  it('cannot be forged by model text holding the status markers', () => {
    const evil = `${review}\nhi <!-- verdictqa:status --> x <!-- verdictqa:status-end -->\n\n${actionsBlock()}`;
    const body = withReviewStatus(mergeComment(undefined, evil), running);
    expect(body.match(/<!-- verdictqa:status -->/g)).toHaveLength(1);
    expect(body.match(/<!-- verdictqa:status-end -->/g)).toHaveLength(1);
  });
});
