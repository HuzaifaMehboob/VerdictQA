import type { Review, ReviewStore } from '@qa/db';
import type { GitHubPort } from '../github/github-app';

/**
 * Team feedback on code review comments (week 16). GitHub sends no webhook
 * for reactions, so they are read before each review of the repo (its most
 * recent comments) and when a PR closes (all of that PR's comments).
 */

export interface FeedbackDeps {
  github: GitHubPort;
  reviews: ReviewStore;
  log?: (line: string) => void;
}

/** Reads 👍/👎 for the repo's recent findings (or one PR's) and stores them. */
export async function syncReactions(
  review: Pick<Review, 'repo' | 'pr' | 'installationId'>,
  deps: FeedbackDeps,
  options: { onlyThisPr?: boolean } = {},
): Promise<number> {
  const targets = deps.reviews.feedbackTargets(review.repo, {
    ...(options.onlyThisPr && { pr: review.pr, limit: 100 }),
  });
  for (const target of targets) {
    try {
      const { up, down } = await deps.github.getReactions(review, target.commentId);
      deps.reviews.setReactions(target.id, up, down);
    } catch (error) {
      // A deleted comment (404) just keeps its last counts.
      if ((error as { status?: number }).status !== 404) throw error;
    }
  }
  return targets.length;
}

/**
 * When a PR closes: a finding counts as addressed when a later commit of the
 * PR changed its file. A rough signal, but it needs no model call.
 */
export async function recordAddressed(
  review: Pick<Review, 'repo' | 'pr' | 'installationId'>,
  finalSha: string,
  deps: FeedbackDeps,
): Promise<number> {
  const found = deps.reviews.findingsAt(review.repo, review.pr);
  const changedSince = new Map<string, Set<string>>();
  for (const finding of found) {
    if (finding.headSha === finalSha) {
      deps.reviews.setAddressed(finding.id, false);
      continue;
    }
    if (!changedSince.has(finding.headSha)) {
      const files = await deps.github.changedFiles(review, finding.headSha, finalSha);
      changedSince.set(finding.headSha, new Set(files));
    }
    deps.reviews.setAddressed(finding.id, changedSince.get(finding.headSha)!.has(finding.path));
  }
  return found.length;
}
