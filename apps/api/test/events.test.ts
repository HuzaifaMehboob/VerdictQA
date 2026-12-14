import { describe, expect, it } from 'vitest';
import { actionsBlock, replaceStatus } from '@qa/review';
import { COMMENT_MARKER } from '../src/github/comment-sections';
import { decideEvent, decideReview, READY_LABEL, REVIEW_LABEL } from '../src/github/events';

/** A pull_request payload with only the fields the decision reads. */
const pullRequest = ({
  action = 'labeled',
  label = READY_LABEL,
  labels = [READY_LABEL],
  branch = 'feature/PD-12-add-item',
  title = 'Add item',
}: {
  action?: string;
  label?: string;
  labels?: string[];
  branch?: string;
  title?: string;
} = {}) => ({
  action,
  label: { name: label },
  installation: { id: 4242 },
  repository: { full_name: 'HuzaifaMehboob/VerdictQA' },
  pull_request: {
    number: 7,
    title,
    head: { ref: branch, sha: 'abc123def456' },
    labels: labels.map((name) => ({ name })),
  },
});

describe('decideEvent', () => {
  it('queues a run when the PR is labelled ready-for-qa', () => {
    expect(decideEvent('pull_request', pullRequest())).toEqual({
      kind: 'queue',
      run: {
        ticket: 'PD-12',
        repo: 'HuzaifaMehboob/VerdictQA',
        pr: 7,
        sha: 'abc123def456',
        installationId: 4242,
        branch: 'feature/PD-12-add-item',
        title: 'Add item',
        trigger: 'labeled',
      },
    });
  });

  it('ignores other labels', () => {
    expect(decideEvent('pull_request', pullRequest({ label: 'bug' }))).toEqual({
      kind: 'ignore',
      reason: 'label "bug" is not ready-for-qa',
    });
  });

  it('queues on new commits only while the PR has the label', () => {
    const labelled = decideEvent('pull_request', pullRequest({ action: 'synchronize' }));
    expect(labelled).toMatchObject({ kind: 'queue', run: { trigger: 'synchronize' } });

    const unlabelled = decideEvent(
      'pull_request',
      pullRequest({ action: 'synchronize', labels: ['bug'] }),
    );
    expect(unlabelled).toMatchObject({ kind: 'ignore' });
  });

  it('takes the key from the title when the branch has none', () => {
    const decision = decideEvent(
      'pull_request',
      pullRequest({ branch: 'feature/add-item', title: 'PD-3: Empty state' }),
    );
    expect(decision).toMatchObject({ kind: 'queue', run: { ticket: 'PD-3' } });
  });

  it('still queues a labelled PR with no Jira key, without a ticket, so it gets a comment', () => {
    const decision = decideEvent(
      'pull_request',
      pullRequest({ branch: 'feature/add-item', title: 'Add item' }),
    );
    expect(decision).toMatchObject({ kind: 'queue', run: { branch: 'feature/add-item' } });
    expect(decision.kind === 'queue' && decision.run.ticket).toBeFalsy();
  });

  it('queues a code review for the verdictqa-review label, and for pushes while it is on', () => {
    const repo = { repo: 'HuzaifaMehboob/VerdictQA', pr: 7, installationId: 4242 };
    expect(
      decideReview('pull_request', pullRequest({ label: REVIEW_LABEL, labels: [REVIEW_LABEL] })),
    ).toEqual({ kind: 'review', review: { ...repo, trigger: 'label' } });
    expect(
      decideReview('pull_request', pullRequest({ action: 'synchronize', labels: [REVIEW_LABEL] })),
    ).toEqual({ kind: 'review', review: { ...repo, trigger: 'push' } });
    expect(
      decideReview('pull_request', pullRequest({ action: 'synchronize', labels: [READY_LABEL] })),
    ).toMatchObject({ kind: 'ignore' });
    expect(decideReview('pull_request', pullRequest({ action: 'closed', labels: [] }))).toEqual({
      kind: 'review',
      review: { ...repo, trigger: 'closed' },
    });
    // The QA flow does not react to the review label.
    expect(
      decideEvent('pull_request', pullRequest({ label: REVIEW_LABEL, labels: [REVIEW_LABEL] })),
    ).toMatchObject({ kind: 'ignore' });
  });

  it('queues a code review for an "@verdictqa review" comment on a PR', () => {
    const comment = ({
      body = 'Looks close. @verdictqa review please',
      type = 'User',
      action = 'created',
      pullRequest = true,
      role = 'OWNER',
    } = {}) => ({
      action,
      installation: { id: 4242 },
      repository: { full_name: 'HuzaifaMehboob/VerdictQA' },
      issue: { number: 7, ...(pullRequest && { pull_request: { url: 'x' } }) },
      comment: { body, user: { type }, author_association: role },
    });
    expect(decideReview('issue_comment', comment())).toEqual({
      kind: 'review',
      review: { repo: 'HuzaifaMehboob/VerdictQA', pr: 7, installationId: 4242, trigger: 'comment' },
    });
    expect(decideReview('issue_comment', comment({ body: '@VerdictQA Review' })).kind).toBe(
      'review',
    );
    expect(
      decideReview('issue_comment', comment({ body: 'reviewed by @verdictqa-bot' })),
    ).toMatchObject({
      kind: 'ignore',
    });
    expect(decideReview('issue_comment', comment({ body: 'please review' })).kind).toBe('ignore');
    expect(decideReview('issue_comment', comment({ type: 'Bot' }))).toMatchObject({
      kind: 'ignore',
      reason: 'comment by a bot',
    });
    expect(decideReview('issue_comment', comment({ pullRequest: false }))).toMatchObject({
      kind: 'ignore',
      reason: 'comment on an issue, not a PR',
    });
    expect(decideReview('issue_comment', comment({ action: 'edited' })).kind).toBe('ignore');
  });

  it('takes "@verdictqa review" only from the owner, members and collaborators', () => {
    const comment = (role?: string) => ({
      action: 'created',
      installation: { id: 4242 },
      repository: { full_name: 'HuzaifaMehboob/VerdictQA' },
      issue: { number: 7, pull_request: { url: 'x' } },
      comment: {
        body: '@verdictqa review',
        user: { type: 'User' },
        ...(role && { author_association: role }),
      },
    });
    for (const role of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
      expect(decideReview('issue_comment', comment(role)).kind).toBe('review');
    }
    for (const role of [
      'CONTRIBUTOR',
      'FIRST_TIME_CONTRIBUTOR',
      'FIRST_TIMER',
      'NONE',
      undefined,
    ]) {
      expect(decideReview('issue_comment', comment(role))).toMatchObject({
        kind: 'ignore',
        reason: 'comment by someone without a role on the repo',
      });
    }
  });

  it('takes the level from an "@verdictqa review <level>" comment', () => {
    const comment = (body: string) => ({
      action: 'created',
      installation: { id: 4242 },
      repository: { full_name: 'HuzaifaMehboob/VerdictQA' },
      issue: { number: 7, pull_request: { url: 'x' } },
      comment: { body, user: { type: 'User' }, author_association: 'OWNER' },
    });
    expect(decideReview('issue_comment', comment('@verdictqa review high'))).toMatchObject({
      kind: 'review',
      review: { trigger: 'comment', level: 'high' },
    });
    const plain = decideReview('issue_comment', comment('@verdictqa review'));
    expect(plain.kind === 'review' && plain.review).not.toHaveProperty('level');
    // An unknown level still asks for a review, at the automatic level.
    const unknown = decideReview('issue_comment', comment('@verdictqa review extreme'));
    expect(unknown).toMatchObject({ kind: 'review', review: { trigger: 'comment' } });
    expect(unknown.kind === 'review' && unknown.review).not.toHaveProperty('level');
  });

  it('queues a review for a verdictqa:<level> label only on a PR with the review label', () => {
    expect(
      decideReview(
        'pull_request',
        pullRequest({ label: 'verdictqa:high', labels: [REVIEW_LABEL, 'verdictqa:high'] }),
      ),
    ).toMatchObject({ kind: 'review', review: { trigger: 'label' } });
    expect(
      decideReview(
        'pull_request',
        pullRequest({ label: 'verdictqa:high', labels: ['verdictqa:high'] }),
      ),
    ).toMatchObject({ kind: 'ignore' });
  });

  it('ignores other actions, other events and odd payloads', () => {
    expect(decideEvent('pull_request', pullRequest({ action: 'opened' }))).toMatchObject({
      kind: 'ignore',
      reason: 'pull_request.opened is not handled',
    });
    expect(decideEvent('push', {})).toMatchObject({ kind: 'ignore' });
    expect(decideEvent('ping', {})).toEqual({ kind: 'ignore', reason: 'ping' });
    expect(decideEvent('pull_request', { action: 'labeled' })).toMatchObject({
      kind: 'ignore',
      reason: 'unexpected pull_request payload',
    });
  });
});

describe('re-run box', () => {
  const RERUN_LABEL = 'Re-run the review';
  const ours = (ticked?: string) => {
    let actions = actionsBlock();
    if (ticked) actions = actions.replace(new RegExp(`\\[ \\]( (\\*\\*)?${ticked})`), '[x]$1');
    return `${COMMENT_MARKER}\n### Code review\n\nNo problems found.\n\n${actions}`;
  };
  const edited = ({
    body = ours(RERUN_LABEL),
    from = ours() as string | null,
    sender = 'User',
    pullRequest = true,
  } = {}) => ({
    action: 'edited',
    installation: { id: 4242 },
    repository: { full_name: 'HuzaifaMehboob/VerdictQA' },
    issue: { number: 7, ...(pullRequest && { pull_request: { url: 'x' } }) },
    comment: { body, user: { type: 'Bot' } },
    sender: { type: sender },
    ...(from !== null && { changes: { body: { from } } }),
  });

  it('queues a review when someone ticks the box on our comment', () => {
    expect(decideReview('issue_comment', edited())).toEqual({
      kind: 'review',
      review: { repo: 'HuzaifaMehboob/VerdictQA', pr: 7, installationId: 4242, trigger: 'comment' },
    });
  });

  it('queues the level when a level box is ticked', () => {
    expect(decideReview('issue_comment', edited({ body: ours('Re-run at High level') }))).toEqual({
      kind: 'review',
      review: {
        repo: 'HuzaifaMehboob/VerdictQA',
        pr: 7,
        installationId: 4242,
        trigger: 'comment',
        level: 'high',
      },
    });
  });

  it('ignores a status rewrite that leaves every box unticked', () => {
    const before = ours(RERUN_LABEL);
    const after = replaceStatus(ours(), { state: 'reviewed', sha: 'abcdef1234' });
    expect(
      decideReview(
        'issue_comment',
        edited({
          body: after,
          from: before,
        }),
      ).kind,
    ).toBe('ignore');
  });

  it('ignores edits that do not tick the box', () => {
    // Already ticked before the edit.
    expect(decideReview('issue_comment', edited({ from: ours(RERUN_LABEL) })).kind).toBe('ignore');
    // Unticked.
    expect(
      decideReview('issue_comment', edited({ body: ours(), from: ours(RERUN_LABEL) })).kind,
    ).toBe('ignore');
    // No previous body to compare with.
    expect(decideReview('issue_comment', edited({ from: null })).kind).toBe('ignore');
  });

  it('ignores bots, other comments and issues', () => {
    expect(decideReview('issue_comment', edited({ sender: 'Bot' })).kind).toBe('ignore');
    const theirs = `Their notes\n- [x] ${RERUN_LABEL}`;
    expect(
      decideReview('issue_comment', edited({ body: theirs, from: theirs.replace('[x]', '[ ]') }))
        .kind,
    ).toBe('ignore');
    expect(decideReview('issue_comment', edited({ pullRequest: false })).kind).toBe('ignore');
  });
});
