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
import { artifactPath } from '../artifact-path';
import { MAX_ATTEMPTS, type Job, type JobStore, type RunStore } from '@qa/db';
import { withRepoSettings, type LoadedConfig, type RepoSettings } from '@qa/shared';
import type { WorkerEnv } from '../env';
import type { GitHubPort } from '../github/github-app';
import { failureComment, NO_TICKET_REASON, runComment, skipComment } from './comment';
import { postJiraSummary } from './jira-report';
import { toFinishRunInput } from './record';
import { resolveTestUrl, type PreviewOptions } from './test-url';

export interface WorkerDeps {
  github: GitHubPort;
  /** Saves every run with its results and artifacts. */
  runs: RunStore;
  /** The repo's saved dashboard settings, if any; they override qa.config.yaml for its runs. */
  repoSettings?: (repo: string) => RepoSettings | undefined;
  config: LoadedConfig;
  /** Repo root: where playwright.config.ts and qa.config.yaml are. */
  root: string;
  /** Run folders go here (data/artifacts/<runId>/), where GET /artifacts serves screenshots from. */
  artifactsDir: string;
  /** The API's base URL, for screenshot links in PR comments. */
  publicUrl: string;
  /**
   * The Jira API token, read when a Jira comment is about to be posted: the
   * encrypted stored credential if there is one, else JIRA_API_TOKEN.
   */
  jiraToken?: () => string | undefined;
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
 * the same engine flow as `qa run`, save the run, post (or update) the PR
 * comment, then post the summary on the Jira ticket.
 * Returns the tested URL, if any, and the comment's URL.
 */
export async function processJob(
  job: Job,
  deps: WorkerDeps,
): Promise<{ url?: string; commentUrl: string }> {
  const log = deps.log ?? (() => {});
  const comment = (body: string) => deps.github.upsertComment(job, body);

  if (!job.ticket) return { commentUrl: await comment(skipComment(NO_TICKET_REASON)) };

  // The repo's dashboard settings (QA-25) over qa.config.yaml.
  const config: LoadedConfig = {
    ...deps.config,
    ...withRepoSettings(deps.config, deps.repoSettings?.(job.repo)),
  };

  const target = await resolveTestUrl(
    job.sha,
    { vercel: deps.vercel, target: config.target },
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

  const usage = new UsageMeter(config.usage.maxPerRun);
  const call = deps.claude ?? ((request) => askClaude(request, { log }));
  const options: RunTicketsOptions = {
    getTicket: deps.getTicket,
    ask: usage.wrap(call),
    models: config.models,
    baseUrl: target.url,
    testsDir,
    // The tests folder is new for every job, so triage verdicts are cached next to the artifacts.
    triageCacheDir: path.join(path.dirname(deps.artifactsDir), 'triage', ...job.repo.split('/')),
    root: deps.root,
    runsDir: deps.artifactsDir,
    headers: deps.headers,
    fetch: deps.fetch,
    usage,
    log,
  };
  const runId = deps.runs.start({
    jobId: job.id,
    repo: job.repo,
    installationId: job.installationId,
    pr: job.pr,
    ticket: job.ticket,
    sha: job.sha,
    url: target.url,
  });
  let run;
  try {
    ({ run } = await (deps.runTickets ?? runTickets)([job.ticket], options));
  } catch (error) {
    deps.runs.crash(runId, error instanceof Error ? error.message : String(error));
    throw error;
  }
  deps.runs.finish(runId, await toFinishRunInput(run, { testsDir, ticket: job.ticket }));
  log(`job ${job.id}: saved as run ${runId}`);

  const body = runComment({
    ticket: job.ticket,
    sha: job.sha,
    url: target.url,
    source: target.source,
    run,
    screenshotUrl: (shot) => artifactUrl(deps, run.runId, shot),
  });
  const commentUrl = await comment(body);
  const jiraToken = deps.jiraToken ? deps.jiraToken() : deps.config.secrets.jiraApiToken;
  await postJiraSummary(
    job.ticket,
    { repo: job.repo, pr: job.pr, sha: job.sha, url: target.url, run },
    {
      config: { ...deps.config, secrets: { ...deps.config.secrets, jiraApiToken: jiraToken } },
      fetch: deps.fetch,
      log,
    },
  );
  return { url: target.url, commentUrl };
}

/** The GET /artifacts/:runId/<file> URL of a screenshot stored in the run's folder. */
export function artifactUrl(
  { root, artifactsDir, publicUrl }: Pick<WorkerDeps, 'root' | 'artifactsDir' | 'publicUrl'>,
  runId: string,
  screenshot: string,
): string | undefined {
  const pathname = artifactPath({ root, artifactsDir }, runId, screenshot);
  return pathname && `${publicUrl}${pathname}`;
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
  if (!job.repoEnabled) {
    // Switched off in the dashboard (QA-22): no test run, no comment.
    store.finish(job.id);
    log(`job ${job.id}: skipped, the agent is switched off for ${job.repo}`);
    return true;
  }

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
