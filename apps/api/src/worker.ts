// The worker: takes queued QA jobs and code reviews one at a time and runs them.
//   npm run worker -w apps/api
import path from 'node:path';
import {
  CredentialStore,
  JobStore,
  openDb,
  RepoSettingsStore,
  ReviewStore,
  RunStore,
  upsertRepo,
  type Db,
} from '@qa/db';
import { DrizzleGraphStore } from '@qa/graph';
import { getTicket, loadDotEnv, ticketsFileSource, vercelBypassHeaders } from '@qa/engine';
import { loadConfig, repoSettingsSchema, secretMasker } from '@qa/shared';
import { parseWorkerEnv } from './env';
import { createGitHub, withMasking } from './github/github-app';
import { repoRoot } from './root';
import { workOnce, type WorkerDeps } from './worker/process-job';
import { announceQueued, reviewOnce, type ReviewDeps } from './worker/process-review';

const IDLE_MS = 2000;

loadDotEnv(process.cwd());
const root = repoRoot();
// Every worker log line is masked: tokens, keys and email addresses never reach the terminal.
const mask = secretMasker(process.env);
const log = (line: string) => console.log(mask(`[worker] ${line}`));

let db: Db;
let store: JobStore;
let reviewStore: ReviewStore;
let deps: WorkerDeps;
let reviewDeps: ReviewDeps;
try {
  const config = loadConfig({ cwd: root });
  const env = parseWorkerEnv(process.env, root);
  db = openDb(env.dbPath);
  store = new JobStore(db);
  const settingsStore = new RepoSettingsStore(db);
  const credentials = env.encryptionKey ? new CredentialStore(db, env.encryptionKey) : undefined;
  reviewStore = new ReviewStore(db);
  // Work left running when the last worker stopped counts as a crash: retried
  // or, on its last try, failed. Its PR gets no failure comment.
  const stopped = 'the worker stopped mid-run';
  for (const { id, status } of store.requeueRunning(stopped))
    log(`job ${id}: ${stopped}, ${status}`);
  for (const { id, status } of reviewStore.requeueRunning(stopped)) {
    log(`review ${id}: ${stopped}, ${status}`);
  }
  const runStore = new RunStore(db);
  const crashedRuns = runStore.crashRunning(stopped);
  if (crashedRuns > 0) log(`${crashedRuns} run(s) marked crashed: ${stopped}`);
  const github = withMasking(createGitHub(env.github), mask);
  const repoSettings = (repo: string) => {
    const saved = settingsStore.get(repo);
    const parsed = saved && repoSettingsSchema.safeParse(saved.settings);
    if (saved && !parsed?.success) log(`ignoring invalid saved settings for ${repo}`);
    return parsed?.success ? parsed.data : undefined;
  };
  // The Jira token from encrypted storage, else JIRA_API_TOKEN; decrypted only when used.
  const jiraToken = () => credentials?.get('JIRA_API_TOKEN') ?? config.secrets.jiraApiToken;
  const getTicketFn = env.ticketsFile
    ? ticketsFileSource(path.resolve(root, env.ticketsFile))
    : (key: string) =>
        getTicket(key, {
          config: { ...config, secrets: { ...config.secrets, jiraApiToken: jiraToken() } },
        });
  reviewDeps = {
    github,
    reviews: reviewStore,
    config,
    repoSettings,
    root,
    mask,
    getTicket: getTicketFn,
    graph: {
      store: new DrizzleGraphStore(db),
      repoId: (repo, installationId) => upsertRepo(db, repo, installationId),
      mcp: { dbPath: env.dbPath, root },
    },
    log,
  };
  deps = {
    github,
    runs: runStore,
    repoSettings,
    config,
    root,
    artifactsDir: env.artifactsDir,
    publicUrl: env.publicUrl,
    jiraToken,
    vercel: env.vercel,
    getTicket: getTicketFn,
    headers: vercelBypassHeaders(process.env),
    log,
  };
  log(
    [
      `ready · jobs and reviews from ${env.dbPath}`,
      env.vercel
        ? `previews from Vercel project ${env.vercel.project}`
        : 'previews off (no VERCEL_TOKEN), using target.stagingUrl',
      `tickets from ${env.ticketsFile ?? 'Jira'}`,
      credentials?.list().some((c) => c.name === 'JIRA_API_TOKEN')
        ? 'Jira token from encrypted storage'
        : config.secrets.jiraApiToken
          ? 'Jira token from JIRA_API_TOKEN'
          : 'Jira comments off (no token)',
      `screenshots served at ${env.publicUrl}/artifacts`,
    ].join(' · '),
  );
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

let stopping = false;
process.on('SIGINT', () => {
  console.log('[worker] stopping after the current job');
  stopping = true;
});

// Reviews whose "Queued" status this process already wrote.
const announced = new Set<number>();
while (!stopping) {
  // Every new review shows "Queued" on its PR at once, even while other work runs.
  await announceQueued(reviewStore, reviewDeps, announced);
  // QA jobs first; a review runs when no job is waiting.
  const worked = (await workOnce(store, deps)) || (await reviewOnce(reviewStore, reviewDeps));
  if (!worked) await new Promise((resolve) => setTimeout(resolve, IDLE_MS));
}
db.$client.close();
