import { describe, expect, it } from 'vitest';
import {
  actionsBlock,
  ACTION_LABELS,
  isTerminal,
  neutralize,
  replaceStatus,
  statusLine,
  statusRegion,
  tickedAction,
  untickActions,
  type ReviewStatus,
} from '../src';

const sha = 'abcdef1234567';

describe('statusLine', () => {
  it('collapses whitespace runs in the reason, error and step to one space', () => {
    expect(statusLine({ state: 'skipped', reason: 'a\n\n  b\tc' })).toBe('⏭️ **Skipped**: a b c');
    expect(statusLine({ state: 'failed', attempts: 3, error: 'x\ny\n  z' })).toBe(
      '⚠️ **Failed** after 3 attempts: x y z',
    );
    expect(statusLine({ state: 'running', sha, step: 'a\nb' })).toBe(
      '🔄 **Reviewing** commit `abcdef1` · a b',
    );
    expect(statusLine({ state: 'retrying', attempt: 1, of: 3, error: 'p\nq' })).toBe(
      '🔁 **Retrying** (attempt 1 of 3): p q',
    );
  });

  it('has the exact text for each state', () => {
    expect(statusLine({ state: 'queued', sha })).toBe('⏳ **Queued** · commit `abcdef1`');
    expect(statusLine({ state: 'running', sha, step: 'Reviewing part 2 of 4' })).toBe(
      '🔄 **Reviewing** commit `abcdef1` · Reviewing part 2 of 4',
    );
    expect(statusLine({ state: 'reviewed', sha })).toBe('✅ **Reviewed** commit `abcdef1`');
    expect(statusLine({ state: 'unchanged', sha })).toBe(
      '✅ **No new changes** since the last review (commit `abcdef1`)',
    );
    expect(statusLine({ state: 'skipped', reason: 'budget used up' })).toBe(
      '⏭️ **Skipped**: budget used up',
    );
    expect(statusLine({ state: 'retrying', attempt: 1, of: 3, error: 'boom' })).toBe(
      '🔁 **Retrying** (attempt 1 of 3): boom',
    );
    expect(statusLine({ state: 'failed', attempts: 3, error: 'boom' })).toBe(
      '⚠️ **Failed** after 3 attempts: boom',
    );
  });

  it('neutralizes reasons and errors', () => {
    expect(statusLine({ state: 'skipped', reason: 'ping @octocat' })).not.toContain('@octocat');
    expect(statusLine({ state: 'failed', attempts: 1, error: 'hi @octocat' })).not.toContain(
      '@octocat',
    );
  });

  it('wraps the line in the markers', () => {
    expect(statusRegion({ state: 'queued', sha })).toBe(
      `<!-- verdictqa:status -->\n${statusLine({ state: 'queued', sha })}\n<!-- verdictqa:status-end -->`,
    );
  });

  it('knows terminal states', () => {
    expect(isTerminal({ state: 'queued', sha })).toBe(false);
    expect(isTerminal({ state: 'running', sha, step: 'x' })).toBe(false);
    expect(isTerminal({ state: 'retrying', attempt: 1, of: 2, error: 'x' })).toBe(false);
    expect(isTerminal({ state: 'reviewed', sha })).toBe(true);
    expect(isTerminal({ state: 'unchanged', sha })).toBe(true);
    expect(isTerminal({ state: 'skipped', reason: 'x' })).toBe(true);
    expect(isTerminal({ state: 'failed', attempts: 1, error: 'x' })).toBe(true);
  });
});

describe('actions', () => {
  it('lists the four unticked boxes', () => {
    expect(actionsBlock()).toBe(
      [
        '**Actions** <sub>· tick a box to run it</sub>',
        '- [ ] **Re-run the review**',
        '- [ ] Re-run at Low level <sub>· lightest</sub>',
        '- [ ] Re-run at Medium level <sub>· balanced</sub>',
        '- [ ] Re-run at High level <sub>· most thorough</sub>',
      ].join('\n'),
    );
  });

  const tick = (label: string, mark = 'x') =>
    actionsBlock().replace(new RegExp(`\\[ \\]( (\\*\\*)?${label})`), `[${mark}]$1`);

  it('finds the box that was ticked', () => {
    expect(tickedAction(actionsBlock(), tick(ACTION_LABELS[0]))).toEqual({});
    expect(tickedAction(actionsBlock(), tick(ACTION_LABELS[1]))).toEqual({ level: 'low' });
    expect(tickedAction(actionsBlock(), tick(ACTION_LABELS[2], 'X'))).toEqual({ level: 'medium' });
    expect(tickedAction(actionsBlock(), tick(ACTION_LABELS[3]))).toEqual({ level: 'high' });
    expect(tickedAction(actionsBlock(), tick(ACTION_LABELS[3]).replaceAll('- [', '* ['))).toEqual({
      level: 'high',
    });
  });

  it('ignores boxes already ticked before, unticking and prose', () => {
    const ticked = tick(ACTION_LABELS[0]);
    expect(tickedAction(ticked, ticked)).toBeUndefined();
    expect(tickedAction(ticked, actionsBlock())).toBeUndefined();
    expect(tickedAction('', 'I typed [x] Re-run the review in prose')).toBeUndefined();
  });

  it('still reads and unticks the plain boxes of comments posted before the restyle', () => {
    const old = ['**Actions**', '- [ ] Re-run the review', '- [ ] Re-run at High level'].join('\n');
    expect(
      tickedAction(old, old.replace('[ ] Re-run the review', '[x] Re-run the review')),
    ).toEqual({});
    expect(tickedAction(old, old.replace('[ ] Re-run at High', '[x] Re-run at High'))).toEqual({
      level: 'high',
    });
    expect(untickActions(old.replaceAll('[ ]', '[x]'))).toBe(old);
  });

  it('unticks every box', () => {
    const all = actionsBlock().replaceAll('[ ]', '[x]');
    expect(untickActions(all)).toBe(actionsBlock());
    expect(untickActions('no boxes')).toBe('no boxes');
  });
});

describe('replaceStatus', () => {
  const results = 'Results text';
  const section = (status: ReviewStatus, actions = actionsBlock()) =>
    `${statusRegion(status)}\n\n${results}\n\n${actions}`;
  const queued: ReviewStatus = { state: 'queued', sha };
  const reviewed: ReviewStatus = { state: 'reviewed', sha };
  const ticked = actionsBlock().replace('[ ] **Re-run the review**', '[x] **Re-run the review**');

  it('keeps the results between the status and the Actions', () => {
    expect(replaceStatus(section(queued), reviewed)).toBe(section(reviewed));
  });

  it('prepends a status when there is none and appends the Actions', () => {
    expect(replaceStatus(results, queued)).toBe(section(queued));
  });

  it('creates a section from nothing', () => {
    expect(replaceStatus('', queued)).toBe(`${statusRegion(queued)}\n\n${actionsBlock()}`);
  });

  it('removes the legacy single box of the previous release before adding the Actions', () => {
    const legacy = `${statusRegion(queued)}\n\n${results}\n\n- [x] Re-run the review`;
    expect(replaceStatus(legacy, { state: 'running', sha, step: 'x' })).toBe(
      `${statusRegion({ state: 'running', sha, step: 'x' })}\n\n${results}\n\n${actionsBlock()}`,
    );
    expect(replaceStatus(`${results}\n* [ ] Re-run the review\n`, queued)).toBe(section(queued));
  });

  it('cannot be forged by model text holding the status markers', () => {
    const forged = 'a <!-- verdictqa:status --> b <!-- verdictqa:status-end --> c';
    const body = replaceStatus(`${results} ${neutralize(forged)}`, queued);
    expect(body.match(/<!-- verdictqa:status -->/g)).toHaveLength(1);
    expect(body.match(/<!-- verdictqa:status-end -->/g)).toHaveLength(1);
  });

  it('unticks the boxes only for a terminal status', () => {
    expect(replaceStatus(section(queued, ticked), reviewed)).toBe(section(reviewed));
    expect(replaceStatus(section(queued, ticked), { state: 'running', sha, step: 'x' })).toBe(
      section({ state: 'running', sha, step: 'x' }, ticked),
    );
  });
});
