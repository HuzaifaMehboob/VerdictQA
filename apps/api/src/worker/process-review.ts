import { rm } from 'node:fs/promises';
import path from 'node:path';
import { MAX_ATTEMPTS, type Review, type ReviewStore } from '@qa/db';
import { askClaude, UsageMeter, type AskClaudeRequest, type ClaudeAnswer } from '@qa/engine';
import {
  diffHash,
  gateFiles,
  inlineCommentBody,
  parseDiff,
  REVIEW_MARKER,
  reviewBody,
  reviewDiff,
} from '@qa/review';
import { withRepoSettings, type LoadedConfig, type RepoSettings } from '@qa/shared';
import type { GitHubPort } from '../github/github-app';
import { checkoutCommit, type CheckoutOptions } from './checkout';

export interface ReviewDeps {
  github: GitHubPort;
  reviews: ReviewStore;
  config: LoadedConfig;
  /** The repo's saved dashboard settings (models, usage cap) over qa.config.yaml. */
  repoSettings?: (repo: string) => RepoSettings | undefined;
  /** Checkouts go under <root>/runs/reviews/<id>, removed after the review. */
  root: string;
  /** Masks secrets (env values, token patterns) in the diff before the model sees it. */
  mask: (text: string) => string;
  /** Injected for tests; default the real Claude Code call and git checkout. */
  claude?: (request: AskClaudeRequest) => Promise<ClaudeAnswer>;
  checkout?: (options: CheckoutOptions) => Promise<void>;
  log?: (line: string) => void;
}

/**
 * Reviews one PR: read it and its diff, check out its head commit for the
 * reviewer to read, ask Claude (read-only tools), verify the findings, and
 * post ONE GitHub review: inline comments on diff lines, the rest in the
 * summary. Files unchanged since the PR's last review and findings it
 * already posted are left out (week 14). Until week 15 adds review
 * settings, the `repair` model (Sonnet) reviews and the `parse` model
 * (Haiku) verifies, within `usage.maxPerRun` calls.
 * Returns the review's URL, or undefined when a push changed nothing to review.
 */
export async function processReview(review: Review, deps: ReviewDeps): Promise<string | undefined> {
  const log = deps.log ?? (() => {});
  const config = {
    ...deps.config,
    ...withRepoSettings(deps.config, deps.repoSettings?.(review.repo)),
  };
  const pull = await deps.github.getPullRequest(review);
  const target = { ...review, sha: pull.headSha };
  const diff = deps.mask(await deps.github.getPullDiff(review));
  const previous = {
    fileHashes: deps.reviews.lastFileHashes(review.repo, review.pr),
    findings: deps.reviews.postedFindings(review.repo, review.pr),
  };

  const dir = path.join(deps.root, 'runs', 'reviews', String(review.id));
  await rm(dir, { recursive: true, force: true });
  const usage = new UsageMeter(config.usage.maxPerRun);
  try {
    // Only check the repo out when a file has changes not reviewed yet.
    const toReview = gateFiles(parseDiff(diff)).files.filter(
      (file) => previous.fileHashes?.[file.path] !== diffHash(file),
    );
    if (toReview.length > 0) {
      await (deps.checkout ?? checkoutCommit)({
        repo: review.repo,
        sha: pull.headSha,
        token: await deps.github.installationToken(review.installationId),
        dir,
      });
      log(`review ${review.id}: checked out ${pull.headSha.slice(0, 7)}`);
    }
    const call = deps.claude ?? ((request) => askClaude(request, { log }));
    const result = await reviewDiff({
      diff,
      title: pull.title,
      description: pull.description,
      ask: usage.wrap(call),
      model: config.models.repair,
      verifyModel: config.models.parse,
      maxCalls: config.usage.maxPerRun,
      repoDir: dir,
      previous,
      log,
    });

    // A push that only re-sent reviewed changes gets no new review (no noise, no calls).
    if (review.trigger === 'push' && result.files.length === 0) {
      deps.reviews.skip(review.id, 'no new changes to review');
      log(`review ${review.id}: nothing new since the last review, nothing posted`);
      return undefined;
    }

    const body = reviewBody({
      ...result,
      reviewedFiles: result.files.length,
      unchangedFiles: result.unchanged.length,
      sha: pull.headSha,
    });
    const reviewUrl = await deps.github.createReview(target, {
      body,
      comments: result.inline.map((finding) => ({
        path: finding.path,
        line: finding.line,
        body: inlineCommentBody(finding),
      })),
    });
    const { total } = usage.report();
    deps.reviews.finish(review.id, {
      headSha: pull.headSha,
      summary: result.summary,
      reviewUrl,
      usage: total,
      confidence: result.confidence,
      fileHashes: result.fileHashes,
      findings: [
        ...result.inline.map((finding) => ({ ...finding, inline: true })),
        ...result.general.map((finding) => ({ ...finding, inline: false })),
      ],
    });
    log(
      `review ${review.id}: ${result.inline.length} inline, ${result.general.length} in summary, ${total.calls} model call(s)`,
    );
    return reviewUrl;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Takes the oldest queued review and runs it. A crash is retried until
 * MAX_ATTEMPTS; then a short review says it could not be done.
 * Returns false when there was nothing to do.
 */
export async function reviewOnce(store: ReviewStore, deps: ReviewDeps): Promise<boolean> {
  const log = deps.log ?? (() => {});
  const review = store.takeNext();
  if (!review) return false;
  if (!review.repoEnabled) {
    store.skip(review.id, 'the agent is switched off for this repo');
    log(`review ${review.id}: skipped, the agent is switched off for ${review.repo}`);
    return true;
  }

  log(
    `review ${review.id}: ${review.repo}#${review.pr} (attempt ${review.attempts} of ${MAX_ATTEMPTS})`,
  );
  try {
    const url = await processReview(review, deps);
    if (url) log(`review ${review.id}: done, ${url}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = store.fail(review.id, message);
    log(
      `review ${review.id}: crashed (${message}); ${status === 'failed' ? 'giving up' : 'will retry'}`,
    );
    if (status === 'failed') {
      await notifyFailure(review, message, deps).catch((notifyError: Error) =>
        log(`review ${review.id}: could not report the failure: ${notifyError.message}`),
      );
    }
  }
  return true;
}

async function notifyFailure(review: Review, message: string, deps: ReviewDeps): Promise<void> {
  const pull = await deps.github.getPullRequest(review);
  await deps.github.createReview(
    { ...review, sha: pull.headSha },
    {
      body: `${REVIEW_MARKER}\n### VerdictQA code review\n\nCould not review this PR after ${MAX_ATTEMPTS} attempts: ${deps.mask(message).slice(0, 300)}`,
      comments: [],
    },
  );
}
