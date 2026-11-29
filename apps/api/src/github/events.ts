import { findIssueKey } from '@qa/engine';
import { z } from 'zod';

/**
 * Decides what a GitHub webhook means for the QA agent, with no I/O, so it
 * is easy to test. A PR is tested when it gets the `ready-for-qa` label, and
 * again on new commits while it still has that label (QA-11). The Jira key
 * comes from the branch name, then the PR title (QA-13).
 */

export const READY_LABEL = 'ready-for-qa';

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

export type EventDecision = { kind: 'queue'; run: QueuedRun } | { kind: 'ignore'; reason: string };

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
