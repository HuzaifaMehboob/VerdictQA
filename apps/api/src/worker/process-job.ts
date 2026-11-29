import path from 'node:path';
import {
  askClaude,
  assertNotBlockedByVercel,
  runTickets,
  TargetError,
  UsageMeter,
  type AskClaudeRequest,
  type ClaudeAnswer,
  type RunTicketsOptions,
  type Ticket,
} from '@qa/engine';
import type { LoadedConfig } from '@qa/shared';
import type { WorkerEnv } from '../env';
import type { GitHubPort } from '../github/github-app';
import { MAX_ATTEMPTS, type Job, type JobStore } from '../jobs/job-store';
import { failureComment, NO_TICKET_REASON, runComment, skipComment } from './comment';
import { resolveTestUrl, type PreviewOptions } from './test-url';

export interface WorkerDeps {
  github: GitHubPort;
  config: LoadedConfig;
  /** Repo root: where playwright.config.ts and qa.config.yaml are. */
  root: string;
  vercel?: WorkerEnv['vercel'];
  getTicket: (key: string) => Promise<Ticket>;
  /** Sent with every request to the app (the Vercel protection bypass). */
  headers: Record<string, string>;
  /** Injected for tests; default the real Claude Code call and the real engine run. */
  claude?: (request: AskClaudeRequest) => Promise<ClaudeAnswer>;
  runTickets?: typeof runTickets;
  fetch?: typeof fetch;
  previewOptions?: PreviewOptions;
  log?: (line: string) => void;
}

/** The repo folder that holds the generated tests, read at the PR's commit. */
const TESTS_PATH = 'tests/qa';

/**
 * Runs one job: find the test URL, fetch the PR's tests at its commit, run
 * the same engine flow as `qa run`, and post (or update) the PR comment.
 * Returns the tested URL, if any, and the comment's URL.
 */
export async function processJob(
  job: Job,
  deps: WorkerDeps,
): Promise<{ url?: string; commentUrl: string }> {
  const log = deps.log ?? (() => {});
  const comment = (body: string) => deps.github.upsertComment(job, body);

  if (!job.ticket) return { commentUrl: await comment(skipComment(NO_TICKET_REASON)) };

  const target = await resolveTestUrl(
    job.sha,
    { vercel: deps.vercel, target: deps.config.target },
    { fetch: deps.fetch, log, ...deps.previewOptions },
  );
  if ('skip' in target) {
    return {
      commentUrl: await comment(skipComment(`Could not test ${job.ticket}: ${target.skip}`)),
    };
  }
  try {
    await assertNotBlockedByVercel(target.url, { headers: deps.headers, fetch: deps.fetch });
  } catch (error) {
    if (!(error instanceof TargetError)) throw error;
    return {
      commentUrl: await comment(skipComment(`Could not test ${job.ticket}: ${error.message}`)),
    };
  }
  log(`job ${job.id}: testing ${target.url} (${target.source})`);

  const testsDir = path.join(deps.root, 'runs', 'jobs', String(job.id), ...TESTS_PATH.split('/'));
  const files = await deps.github.downloadDir(job, TESTS_PATH, testsDir);
  log(`job ${job.id}: ${files.length} files from ${TESTS_PATH} at ${job.sha.slice(0, 7)}`);

  const usage = new UsageMeter(deps.config.usage.maxPerRun);
  const call = deps.claude ?? ((request) => askClaude(request, { log }));
  const options: RunTicketsOptions = {
    getTicket: deps.getTicket,
    ask: usage.wrap(call),
    models: deps.config.models,
    baseUrl: target.url,
    testsDir,
    root: deps.root,
    runsDir: path.join(deps.root, 'runs'),
    headers: deps.headers,
    fetch: deps.fetch,
    usage,
    log,
  };
  const { run } = await (deps.runTickets ?? runTickets)([job.ticket], options);

  const body = runComment({
    ticket: job.ticket,
    sha: job.sha,
    url: target.url,
    source: target.source,
    run,
  });
  return { url: target.url, commentUrl: await comment(body) };
}

/**
 * Takes the oldest queued job and runs it. A crash sends the job back to the
 * queue until it has had MAX_ATTEMPTS tries; then it is marked failed and the
 * PR gets a short failure comment. Returns false when there was nothing to do.
 */
export async function workOnce(store: JobStore, deps: WorkerDeps): Promise<boolean> {
  const log = deps.log ?? (() => {});
  const job = store.takeNext();
  if (!job) return false;

  log(
    `job ${job.id}: ${job.ticket ?? 'no ticket'} for ${job.repo}#${job.pr} (attempt ${job.attempts} of ${MAX_ATTEMPTS})`,
  );
  try {
    const { url, commentUrl } = await processJob(job, deps);
    store.finish(job.id, url);
    log(`job ${job.id}: done, comment ${commentUrl}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = store.fail(job.id, message);
    log(`job ${job.id}: crashed (${message}); ${status === 'failed' ? 'giving up' : 'will retry'}`);
    if (status === 'failed') {
      await deps.github
        .upsertComment(job, failureComment(job.ticket, message, job.attempts))
        .catch((commentError: Error) =>
          log(`job ${job.id}: could not comment: ${commentError.message}`),
        );
    }
  }
  return true;
}
