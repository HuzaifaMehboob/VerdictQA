import { findIssueKey } from '@qa/engine';
import { LEVEL_LABEL, tickedAction } from '@qa/review';
import { COMMENT_MARKER } from './comment-sections';
import type { Level } from '@qa/shared/settings';
import { z } from 'zod';

/**
 * Decides what a GitHub webhook means for the QA agent, with no I/O, so it
 * is easy to test. A PR is tested when it gets the `ready-for-qa` label, and
 * again on new commits while it still has that label (QA-11). The Jira key
 * comes from the branch name, then the PR title (QA-13).
 *
 * A code review (weeks 13-14) is decided separately, by decideReview: the
 * `verdictqa-review` label, a PR comment saying `@verdictqa review`, or new
 * commits on a PR that has the label. One push can queue both. A closed PR
 * queues a feedback-only job (week 16).
 */

export const READY_LABEL = 'ready-for-qa';
export const REVIEW_LABEL = 'verdictqa-review';
const REVIEW_COMMAND = /(^|\s)@verdictqa\s+review(?:\s+(low|medium|high))?\b/i;
/** Who may ask for a review in a comment; others (fork authors, strangers) would spend the owner's Claude usage. */
const COMMENT_ROLES = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export interface QueuedRun {
  /** Missing when neither the branch nor the title has a Jira key. */
  ticket?: string;
  /** owner/name */
  repo: string;
  pr: number;
  /** Head commit of the PR. */
  sha: string;
  /** The GitHub App installation that sent the event; needed to comment back. */
  installationId: number;
  branch: string;
  title: string;
  trigger: 'labeled' | 'synchronize';
}

export interface QueuedReview {
  /** owner/name */
  repo: string;
  pr: number;
  installationId: number;
  /** 'closed' records team feedback (reactions, addressed findings); it posts nothing. */
  trigger: 'label' | 'comment' | 'push' | 'closed';
  /** The level asked for in an `@verdictqa review <level>` comment; applies to this run only. */
  level?: Level;
}

export type EventDecision = { kind: 'queue'; run: QueuedRun } | { kind: 'ignore'; reason: string };
export type ReviewDecision =
  { kind: 'review'; review: QueuedReview } | { kind: 'ignore'; reason: string };

/** The parts of a pull_request event payload that we read. */
const pullRequestEvent = z.object({
  action: z.string(),
  label: z.object({ name: z.string() }).optional(),
  installation: z.object({ id: z.number() }),
  repository: z.object({ full_name: z.string() }),
  pull_request: z.object({
    number: z.number(),
    title: z.string(),
    head: z.object({ ref: z.string(), sha: z.string() }),
    labels: z.array(z.object({ name: z.string() })),
  }),
});

/** The parts of an issue_comment event payload that we read. */
const issueCommentEvent = z.object({
  action: z.string(),
  installation: z.object({ id: z.number() }),
  repository: z.object({ full_name: z.string() }),
  issue: z.object({ number: z.number(), pull_request: z.object({}).passthrough().optional() }),
  comment: z.object({
    body: z.string().nullable(),
    user: z.object({ type: z.string() }),
    author_association: z.string().optional(),
  }),
  /** Who made the change; on an edit, the person who ticked the box (not the comment's author). */
  sender: z.object({ type: z.string() }).optional(),
  changes: z.object({ body: z.object({ from: z.string() }).optional() }).optional(),
});

/**
 * Someone ticked an action box on VerdictQA's own PR comment: it was unticked
 * before this edit and is ticked now. GitHub lets only people with write
 * access tick a box in another user's comment. Returns the level box ticked, if any.
 */
function tickedOnOurComment(
  event: z.infer<typeof issueCommentEvent>,
): { level?: Level } | undefined {
  const body = event.comment.body ?? '';
  const before = event.changes?.body?.from;
  if (event.sender?.type === 'Bot' || !body.includes(COMMENT_MARKER) || before === undefined)
    return undefined;
  return tickedAction(before, body);
}

function decideComment(payload: unknown): ReviewDecision {
  const parsed = issueCommentEvent.safeParse(payload);
  if (!parsed.success) return { kind: 'ignore', reason: 'unexpected issue_comment payload' };
  const { action, installation, repository, issue, comment } = parsed.data;
  if (action === 'edited') {
    const ticked = issue.pull_request ? tickedOnOurComment(parsed.data) : undefined;
    if (!ticked) return { kind: 'ignore', reason: 'edit does not tick a re-run box' };
    return {
      kind: 'review',
      review: {
        repo: repository.full_name,
        pr: issue.number,
        installationId: installation.id,
        trigger: 'comment',
        ...(ticked.level && { level: ticked.level }),
      },
    };
  }
  if (action !== 'created')
    return { kind: 'ignore', reason: `issue_comment.${action} is not handled` };
  if (!issue.pull_request) return { kind: 'ignore', reason: 'comment on an issue, not a PR' };
  // Bots (including VerdictQA itself) never trigger a review.
  if (comment.user.type === 'Bot') return { kind: 'ignore', reason: 'comment by a bot' };
  const command = REVIEW_COMMAND.exec(comment.body ?? '');
  if (!command) return { kind: 'ignore', reason: 'comment does not ask for a review' };
  if (!COMMENT_ROLES.has(comment.author_association ?? '')) {
    return { kind: 'ignore', reason: 'comment by someone without a role on the repo' };
  }
  const level = command[2]?.toLowerCase() as Level | undefined;
  return {
    kind: 'review',
    review: {
      repo: repository.full_name,
      pr: issue.number,
      installationId: installation.id,
      trigger: 'comment',
      ...(level && { level }),
    },
  };
}

/** Whether an event asks for a code review. */
export function decideReview(event: string, payload: unknown): ReviewDecision {
  if (event === 'issue_comment') return decideComment(payload);
  if (event !== 'pull_request')
    return { kind: 'ignore', reason: `${event} is not a review trigger` };
  const parsed = pullRequestEvent.safeParse(payload);
  if (!parsed.success) return { kind: 'ignore', reason: 'unexpected pull_request payload' };
  const { action, label, installation, repository, pull_request: pr } = parsed.data;

  let trigger: QueuedReview['trigger'];
  const hasReviewLabel = pr.labels.some((l) => l.name === REVIEW_LABEL);
  if (action === 'labeled' && label?.name === REVIEW_LABEL) trigger = 'label';
  // A level label added to a PR already marked for review asks for a fresh review.
  else if (action === 'labeled' && LEVEL_LABEL.test(label?.name ?? '') && hasReviewLabel) {
    trigger = 'label';
  } else if (action === 'synchronize' && hasReviewLabel) {
    trigger = 'push';
  } else if (action === 'closed') {
    trigger = 'closed';
  } else {
    return { kind: 'ignore', reason: 'not a review trigger' };
  }
  return {
    kind: 'review',
    review: { repo: repository.full_name, pr: pr.number, installationId: installation.id, trigger },
  };
}

/** Whether an event asks for a QA run (the ready-for-qa flow). */
export function decideEvent(event: string, payload: unknown): EventDecision {
  if (event === 'ping') return { kind: 'ignore', reason: 'ping' };
  if (event !== 'pull_request')
    return { kind: 'ignore', reason: `${event || 'unknown'} events are not handled` };

  const parsed = pullRequestEvent.safeParse(payload);
  if (!parsed.success) return { kind: 'ignore', reason: 'unexpected pull_request payload' };
  const { action, label, installation, repository, pull_request: pr } = parsed.data;

  let trigger: QueuedRun['trigger'];
  if (action === 'labeled') {
    if (label?.name !== READY_LABEL) {
      return { kind: 'ignore', reason: `label "${label?.name ?? ''}" is not ${READY_LABEL}` };
    }
    trigger = 'labeled';
  } else if (action === 'synchronize') {
    if (!pr.labels.some((l) => l.name === READY_LABEL)) {
      return { kind: 'ignore', reason: `new commits, but the PR is not labelled ${READY_LABEL}` };
    }
    trigger = 'synchronize';
  } else {
    return { kind: 'ignore', reason: `pull_request.${action} is not handled` };
  }

  const ticket = findIssueKey(pr.head.ref, pr.title);
  return {
    kind: 'queue',
    run: {
      ...(ticket && { ticket }),
      repo: repository.full_name,
      pr: pr.number,
      sha: pr.head.sha,
      installationId: installation.id,
      branch: pr.head.ref,
      title: pr.title,
      trigger,
    },
  };
}
