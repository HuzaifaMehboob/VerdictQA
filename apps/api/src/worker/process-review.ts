import { rm } from 'node:fs/promises';
import path from 'node:path';
import { MAX_ATTEMPTS, type Review, type ReviewStore } from '@qa/db';
import {
  askClaude,
  findIssueKey,
  UsageMeter,
  type AskClaudeRequest,
  type ClaudeAnswer,
  type Ticket,
} from '@qa/engine';
import {
  alreadyReviewed,
  enforcedFloor,
  gateFiles,
  inlineCommentBody,
  LEVEL_CONFIG_FILE,
  LEVEL_PROFILES,
  parsePathRules,
  parseDiff,
  pickRequest,
  resolveLevel,
  REVIEW_MARKER,
  reviewBody,
  reviewDiff,
  reviewIdMarker,
  gitHistory,
  reviewSection,
  scoreRisk,
  type CriterionRef,
  type LevelInfo,
  type LevelProfile,
  type ReviewResult,
  type ReviewStatus,
} from '@qa/review';
import { withRepoSettings, type LoadedConfig, type RepoSettings } from '@qa/shared';
import {
  REVIEW_SECTION_MARKER,
  type GitHubPort,
  type PrTarget,
  type PullRequestInfo,
} from '../github/github-app';
import { checkoutCommit, type CheckoutOptions } from './checkout';
import {
  reviewContextSource,
  type ContextSourceInput,
  type GraphDeps,
  type ReviewContextSource,
} from './context-source';
import { recordAddressed, syncReactions } from './review-feedback';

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
  /** The code graph: with it, the context pack reads callers from the index of the PR's base. */
  graph?: GraphDeps;
  /** The context pack's code source (only used when the level turns the pack on); injected for tests. */
  contextSource?: (input: ContextSourceInput) => Promise<ReviewContextSource>;
  /** Reads the PR's Jira ticket, so the review can say which criteria the diff touches. */
  getTicket?: (key: string) => Promise<Ticket>;
  log?: (line: string) => void;
}

/**
 * Reviews one PR: read it and its diff, check out its head commit for the
 * reviewer to read, ask Claude (read-only tools), verify the findings, and
 * post ONE GitHub review: inline comments on diff lines, the rest in the
 * summary. Files unchanged since the PR's last review and findings it
 * already posted are left out (week 14). The repo's review settings and its
 * `.verdictqa/rules.md` decide what is reviewed (week 15). The review's level
 * (Low, Medium or High) decides the models, strictness, inline cap and call
 * limit; it comes from the repo's limits, the PR's request and the diff's risk.
 * Calls stay within `usage.maxPerRun` and the repo's monthly budget.
 * Returns the review's URL, or undefined when nothing was posted.
 */
export async function processReview(review: Review, deps: ReviewDeps): Promise<string | undefined> {
  const log = deps.log ?? (() => {});
  const config = {
    ...deps.config,
    ...withRepoSettings(deps.config, deps.repoSettings?.(review.repo)),
  };
  const settings = config.review;

  // A closed PR: record the team's reactions and which findings were addressed; post nothing.
  if (review.trigger === 'closed') {
    const pull = await deps.github.getPullRequest(review);
    const comments = await syncReactions(review, deps, { onlyThisPr: true });
    const findings = await recordAddressed(review, pull.headSha, deps);
    return skip(
      review,
      deps,
      `feedback recorded (${comments} comments, ${findings} findings)`,
      true,
    );
  }

  // A push the settings turn off stays quiet; a request is told why it was skipped.
  if (!settings.enabled) {
    return skip(review, deps, 'code review is off in the repo settings', review.trigger === 'push');
  }
  if (review.trigger === 'push' && !settings.onPush) {
    return skip(review, deps, 'reviews on push are off in the repo settings', true);
  }

  // An earlier attempt may have died after posting: never post the same review twice.
  if (review.attempts > 1 && deps.reviews.hasSavedResult(review.id)) {
    const posted = await deps.github.findReview(review, reviewIdMarker(review.id));
    if (posted) return recoverPosted(review, posted, deps);
  }

  let pull = await deps.github.getPullRequest(review);
  let target = { ...review, sha: pull.headSha };
  const running = (step: string) =>
    setStatus(review, { state: 'running', sha: pull.headSha, step }, deps);

  // The monthly budget: a push gets no review body (its status says why), an
  // explicit request also gets a short review saying why.
  const left =
    settings.monthlyCalls === undefined
      ? Number.POSITIVE_INFINITY
      : settings.monthlyCalls - deps.reviews.callsThisMonth(review.repo);
  if (left <= 0) {
    const reason = `the monthly review budget (${settings.monthlyCalls} model calls) is used up`;
    if (review.trigger === 'push') return skip(review, deps, reason);
    const reviewUrl = await deps.github.createReview(target, {
      body: `${REVIEW_MARKER}
### VerdictQA code review

Not reviewed: ${reason}. It resets on the 1st, or raise it in the repo settings.`,
      comments: [],
    });
    deps.reviews.skip(review.id, reason);
    await setStatus(review, { state: 'skipped', reason }, deps);
    return reviewUrl;
  }

  let rawDiff = await deps.github.getPullDiff(review);
  // A push between the two reads would put one commit's comments on another's diff.
  const latest = await deps.github.getPullRequest(review);
  if (latest.headSha !== pull.headSha) {
    pull = latest;
    target = { ...review, sha: pull.headSha };
    rawDiff = await deps.github.getPullDiff(review);
  }
  const diff = deps.mask(rawDiff);
  // Rules come from the base commit: a PR must not rewrite the rules it is reviewed under.
  const rules = await deps.github.readFile({ ...target, sha: pull.baseSha }, RULES_FILE);
  const parsed = parseDiff(diff);
  // Checked before gating, because the gate drops `.verdictqa/` files.
  const rulesChanged = parsed.some(
    (file) => file.path === RULES_FILE || file.oldPath === RULES_FILE,
  );
  // Gate the diff once: the same files set the level and decide what is new to review.
  const gated = gateFiles(parsed, settings.ignorePaths).files;
  const { profile, info } = await resolveReviewLevel({
    review,
    pull,
    target,
    paths: gated.map((file) => file.path),
    settings: config.review,
    github: deps.github,
  });
  const previous = {
    fileHashes: deps.reviews.lastFileHashes(review.repo, review.pr),
    findings: deps.reviews.postedFindings(review.repo, review.pr),
    overview: deps.reviews.lastOverview(review.repo, review.pr),
  };
  // Fresh 👍/👎 first, so a kind the team just turned off is already left out.
  await syncReactions(review, deps).catch((error: Error) =>
    log(`review ${review.id}: could not read reactions: ${error.message}`),
  );
  const suppressedKinds = deps.reviews.suppressedKinds(review.repo);
  const criteria = await ticketCriteria(pull, review, deps);

  const dir = path.join(deps.root, 'runs', 'reviews', String(review.id));
  await rm(dir, { recursive: true, force: true });
  const usage = new UsageMeter(config.usage.maxPerRun);
  let saved = false;
  try {
    // Only check the repo out when a file has changes not reviewed yet.
    const toReview = gated.filter(
      (file) => !alreadyReviewed(file, previous.fileHashes?.[file.path], rules, profile.strictness),
    );
    const packed = profile.context.mode === 'pack';
    // The pack compares old and new code, so its base is where the PR branched off, as
    // in the diff: against the branch's tip, others' newer changes look like the PR's own.
    const contextBase =
      packed && toReview.length > 0 ? await mergeBaseOf(review, pull, deps) : pull.baseSha;
    if (toReview.length > 0) {
      await (deps.checkout ?? checkoutCommit)({
        repo: review.repo,
        sha: pull.headSha,
        baseSha: contextBase,
        token: await deps.github.installationToken(review.installationId),
        dir,
        ...(packed && { historyDepth: profile.context.historyCommits }),
      });
      log(`review ${review.id}: checked out ${pull.headSha.slice(0, 7)}`);
    }
    const call = deps.claude ?? ((request) => askClaude(request, { log }));
    const result = await reviewDiff({
      diff,
      title: pull.title,
      description: pull.description,
      ask: usage.wrap(call),
      model: config.models[profile.model],
      verifyModel: config.models[profile.verifyModel],
      maxCalls: Math.min(profile.maxCalls, config.usage.maxPerRun, left),
      maxTurns: profile.maxTurns,
      maxInline: profile.maxInline,
      strictness: profile.strictness,
      ignorePaths: settings.ignorePaths,
      rules,
      ...(criteria && { criteria }),
      suppressedKinds,
      ...(packed && {
        context: {
          ...(await (deps.contextSource ?? reviewContextSource)({
            repoDir: dir,
            baseSha: contextBase,
            repo: review.repo,
            installationId: review.installationId,
            changedPaths: gated.map((file) => file.path),
            ...(deps.graph && { graph: deps.graph }),
            log: (line) => log(`review ${review.id}: ${line}`),
          })),
          maxTokens: profile.context.maxTokens,
          callersPerSymbol: profile.context.callersPerSymbol,
          testsPerSymbol: profile.context.testsPerSymbol,
          repoMapTokens: profile.context.repoMapTokens,
          ...(profile.context.historyCommits > 0 && {
            history: () =>
              gitHistory({
                repoDir: dir,
                baseSha: contextBase,
                commits: profile.context.historyCommits,
              }),
          }),
        },
      }),
      repoDir: dir,
      previous,
      log,
      onStep: running,
      isStale: async () => (await deps.github.getPullRequest(review)).headSha !== pull.headSha,
    });

    // A push that only re-sent reviewed changes gets no new review (no noise, no calls).
    if (review.trigger === 'push' && result.files.length === 0) {
      deps.reviews.skip(review.id, 'no new changes to review');
      log(`review ${review.id}: nothing new since the last review, nothing posted`);
      await setStatus(review, { state: 'unchanged', sha: pull.headSha }, deps);
      return undefined;
    }

    const body = reviewBody({
      ...result,
      id: review.id,
      reviewedFiles: result.files.length,
      unchangedFiles: result.unchanged.length,
      sha: pull.headSha,
      level: info,
      rulesChanged,
    });
    await running('Posting the review');
    const { total, calls } = usage.report();
    // Saved first: if the worker dies between posting and saving, the retry must know.
    deps.reviews.saveResult(review.id, {
      headSha: pull.headSha,
      summary: result.summary,
      usage: total,
      usageDetail: calls,
      confidence: result.confidence,
      confidenceReason: result.confidenceReason,
      overview: result.overview,
      level: info,
      fileHashes: result.fileHashes,
      findings: [
        ...result.inline.map((finding) => ({ ...finding, inline: true })),
        ...result.general.map((finding) => ({ ...finding, inline: false })),
      ],
    });
    saved = true;
    const reviewUrl = await deps.github.createReview(target, {
      body,
      comments: result.inline.map((finding) => ({
        path: finding.path,
        line: finding.line,
        body: inlineCommentBody(finding),
      })),
    });
    deps.reviews.markPosted(review.id, reviewUrl);
    log(
      `review ${review.id}: ${result.inline.length} inline, ${result.general.length} in summary, ${total.calls} model call(s)`,
    );
    // The review is posted: what follows must never fail the job (a retry would post it twice).
    await afterReview(review, target, reviewUrl, result, info, deps).catch(async (error: Error) => {
      log(`review ${review.id}: follow-up step failed: ${error.message}`);
      // The review is posted: never leave the comment saying "Reviewing".
      await setStatus(review, { state: 'reviewed', sha: pull.headSha }, deps);
    });
    // The parts a newer commit cut short are reviewed at that commit. The push usually
    // queued a review already (this then adds nothing); on a PR without the label it did not.
    if (result.stale) {
      deps.reviews.add({
        repo: review.repo,
        pr: review.pr,
        installationId: review.installationId,
        trigger: review.trigger,
        ...(review.requestedLevel && { level: review.requestedLevel }),
      });
    }
    return reviewUrl;
  } catch (error) {
    // The calls of a failed attempt were made: they count in the monthly budget.
    if (!saved) deps.reviews.addUsage(review.id, usage.report().total);
    throw error;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The commit the PR branched from; the base branch's tip when GitHub cannot say. */
async function mergeBaseOf(
  review: Review,
  pull: PullRequestInfo,
  deps: ReviewDeps,
): Promise<string> {
  try {
    return await deps.github.mergeBase(review, pull.baseSha, pull.headSha);
  } catch (error) {
    deps.log?.(
      `review ${review.id}: no merge base, using the base branch: ${(error as Error).message}`,
    );
    return pull.baseSha;
  }
}

/** The team's review rules, read from the PR's base commit; changes in the PR apply after it merges. */
export const RULES_FILE = '.verdictqa/rules.md';

/**
 * Works out the review's level from the repo's limits, the PR's request and
 * the diff's risk. Path rules come from the base commit, so a PR cannot edit
 * the rules that review it. A bad config file is reported, never fatal.
 */
async function resolveReviewLevel(options: {
  review: Review;
  pull: PullRequestInfo;
  target: PrTarget;
  paths: string[];
  settings: RepoSettings['review'];
  github: GitHubPort;
}): Promise<{ profile: LevelProfile; info: LevelInfo }> {
  const { review, pull, target, paths, settings, github } = options;
  const configText = await github.readFile({ ...target, sha: pull.baseSha }, LEVEL_CONFIG_FILE);
  const { rules, error } = parsePathRules(configText);
  const risk = scoreRisk(paths, rules);
  const resolution = resolveLevel({
    request: pickRequest({
      ...(review.requestedLevel && { comment: review.requestedLevel }),
      labels: pull.labels,
      description: pull.description,
    }),
    auto: risk.level,
    floor: enforcedFloor(paths, rules),
    settings,
  });
  const info: LevelInfo = {
    ...resolution,
    score: risk.score,
    reasons: risk.reasons,
    notes: error ? [...resolution.notes, error] : resolution.notes,
  };
  return {
    profile: LEVEL_PROFILES[resolution.level],
    info,
  };
}

/** The linked Jira ticket's criteria (key from the branch, then the title), if any. */
async function ticketCriteria(
  pull: PullRequestInfo,
  review: Review,
  deps: ReviewDeps,
): Promise<{ ticket: string; items: CriterionRef[] } | undefined> {
  const key = findIssueKey(pull.branch, pull.title);
  if (!key || !deps.getTicket) return undefined;
  try {
    const ticket = await deps.getTicket(key);
    const items = ticket.acceptanceCriteria.map((text, index) => ({ id: `AC${index + 1}`, text }));
    return items.length > 0 ? { ticket: key, items } : undefined;
  } catch (error) {
    deps.log?.(`review ${review.id}: could not read ${key}: ${(error as Error).message}`);
    return undefined;
  }
}

/**
 * After the review is posted: link its inline comments (for reading
 * reactions later), update the code review part of the one PR comment, and
 * add an advisory Check Run. The Check Run needs the App's Checks permission;
 * without it, it is skipped.
 */
async function afterReview(
  review: Review,
  target: PrTarget,
  reviewUrl: string,
  result: ReviewResult,
  level: LevelInfo,
  deps: ReviewDeps,
): Promise<void> {
  let open = result.open;
  if (result.inline.length > 0) {
    const linked = await linkComments(review, reviewUrl, deps);
    // This run's inline findings get the id of the comment posted on their line.
    open = result.open.map((finding) => {
      if (finding.earlier || !finding.inline) return finding;
      const match = linked.find((c) => c.path === finding.path && c.line === finding.line);
      return match ? { ...finding, commentId: match.commentId } : finding;
    });
  }

  // Nothing new reviewed (no model call): the PR comment's results are still
  // right; only its status says so.
  if (result.files.length === 0) {
    await setStatus(review, { state: 'unchanged', sha: target.sha }, deps);
  } else {
    await deps.github.upsertComment(
      target,
      `${REVIEW_SECTION_MARKER}\n${reviewSection({
        level,
        open,
        confidence: result.confidence,
        confidenceReason: result.confidenceReason,
        overview: result.overview,
        criteria: result.criteria,
        skipped: result.skipped,
        // The comment covers the whole PR: files reviewed now and unchanged since.
        reviewedFiles: result.files.length + result.unchanged.length,
        prUrl: reviewUrl.replace(/#.*$/, ''),
        reviewUrl,
        sha: target.sha,
        status: { state: 'reviewed', sha: target.sha },
      })}`,
    );
  }

  // The whole PR's open P0/P1, including earlier ones on unchanged files.
  const serious = result.open.filter((f) => f.severity !== 'P2').length;
  try {
    await deps.github.createCheckRun(target, {
      conclusion: serious > 0 ? 'neutral' : 'success',
      title:
        serious > 0
          ? `${serious} P0/P1 finding${serious === 1 ? '' : 's'} to look at`
          : 'No P0 or P1 findings',
      summary: result.summary || 'See the review on the PR.',
    });
  } catch (error) {
    if ((error as { status?: number }).status !== 403) throw error;
    deps.log?.(`review ${review.id}: no Check Run (the GitHub App needs the Checks permission)`);
  }
}

/** Ties the review's findings to their inline comments, to read reactions later. */
async function linkComments(review: Review, reviewUrl: string, deps: ReviewDeps) {
  const reviewId = Number(/pullrequestreview-(\d+)/.exec(reviewUrl)?.[1]);
  if (!reviewId) return [];
  const comments = await deps.github.listReviewComments(review, reviewId);
  const linked = comments.flatMap((comment) =>
    comment.line === null
      ? []
      : [{ path: comment.path, line: comment.line, commentId: comment.id }],
  );
  deps.reviews.setCommentIds(review.id, linked);
  return linked;
}

/** Finishes a review that an earlier attempt posted before it stopped: no model call, no new post. */
async function recoverPosted(review: Review, reviewUrl: string, deps: ReviewDeps): Promise<string> {
  deps.reviews.markPosted(review.id, reviewUrl);
  deps.log?.(`review ${review.id}: already posted by an earlier attempt, ${reviewUrl}`);
  const { headSha } = deps.reviews.get(review.id)!;
  await linkComments(review, reviewUrl, deps).catch((error: Error) =>
    deps.log?.(`review ${review.id}: could not link its comments: ${error.message}`),
  );
  if (headSha) await setStatus(review, { state: 'reviewed', sha: headSha }, deps);
  return reviewUrl;
}

/** Closes a review that will not run; the PR comment says why unless `quiet`. */
async function skip(
  review: Review,
  deps: ReviewDeps,
  reason: string,
  quiet = false,
): Promise<undefined> {
  deps.reviews.skip(review.id, reason);
  deps.log?.(`review ${review.id}: skipped, ${reason}`);
  if (!quiet) await setStatus(review, { state: 'skipped', reason }, deps);
  return undefined;
}

/**
 * Shows where a review is in the status line of VerdictQA's PR comment. The
 * one place a status is written: a failure is only logged, never fails the job.
 */
async function setStatus(review: Review, status: ReviewStatus, deps: ReviewDeps): Promise<void> {
  try {
    await deps.github.setReviewStatus(review, status);
  } catch (error) {
    deps.log?.(
      `review ${review.id}: could not update the status (${status.state}): ${(error as Error).message}`,
    );
  }
}

/**
 * Shows "Queued" on each waiting review not announced yet by this process
 * (`announced` is kept between calls). Closed PRs and pushes the repo or its
 * settings turn off stay quiet: they will be skipped without a word.
 */
export async function announceQueued(
  store: ReviewStore,
  deps: ReviewDeps,
  announced: Set<number>,
): Promise<void> {
  for (const review of store.queued()) {
    if (announced.has(review.id)) continue;
    announced.add(review.id);
    const settings = withRepoSettings(deps.config, deps.repoSettings?.(review.repo)).review;
    const quiet =
      review.trigger === 'closed' ||
      (review.trigger === 'push' && (!review.repoEnabled || !settings.enabled || !settings.onPush));
    if (quiet) continue;
    try {
      const pull = await deps.github.getPullRequest(review);
      await setStatus(review, { state: 'queued', sha: pull.headSha }, deps);
    } catch (error) {
      deps.log?.(`review ${review.id}: could not announce it: ${(error as Error).message}`);
    }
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
    const reason = 'the agent is switched off for this repo';
    store.skip(review.id, reason);
    log(`review ${review.id}: skipped, the agent is switched off for ${review.repo}`);
    // Only a request is told; a push or a closed PR stays quiet.
    if (review.trigger === 'label' || review.trigger === 'comment') {
      await setStatus(review, { state: 'skipped', reason }, deps);
    }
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
    // A closed PR only records feedback: it has no status to show.
    const showStatus = review.trigger !== 'closed';
    const shown = deps.mask(message).slice(0, 300);
    if (status !== 'failed') {
      if (showStatus) {
        await setStatus(
          review,
          { state: 'retrying', attempt: review.attempts + 1, of: MAX_ATTEMPTS, error: shown },
          deps,
        );
      }
      return true;
    }
    await notifyFailure(review, message, deps).catch((notifyError: Error) =>
      log(`review ${review.id}: could not report the failure: ${notifyError.message}`),
    );
    if (showStatus) {
      await setStatus(review, { state: 'failed', attempts: review.attempts, error: shown }, deps);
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
