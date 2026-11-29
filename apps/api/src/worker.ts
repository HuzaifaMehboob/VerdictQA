// The worker: takes queued jobs one at a time and runs them.
//   npm run worker -w apps/api
import path from 'node:path';
import { getTicket, loadDotEnv, ticketsFileSource, vercelBypassHeaders } from '@qa/engine';
import { loadConfig } from '@qa/shared';
import { parseWorkerEnv } from './env';
import { createGitHub } from './github/github-app';
import { JobStore } from './jobs/job-store';
import { repoRoot } from './root';
import { workOnce, type WorkerDeps } from './worker/process-job';

const IDLE_MS = 2000;

loadDotEnv(process.cwd());
const root = repoRoot();

let deps: WorkerDeps;
let store: JobStore;
try {
  const config = loadConfig({ cwd: root });
  const env = parseWorkerEnv(process.env, root);
  store = new JobStore(env.dbPath);
  deps = {
    github: createGitHub(env.github),
    config,
    root,
    vercel: env.vercel,
    getTicket: env.ticketsFile
      ? ticketsFileSource(path.resolve(root, env.ticketsFile))
      : (key) => getTicket(key, { config }),
    headers: vercelBypassHeaders(process.env),
    log: (line) => console.log(`[worker] ${line}`),
  };
  console.log(
    `[worker] ready · jobs from ${env.dbPath} · previews ${env.vercel ? `from Vercel project ${env.vercel.project}` : 'off (no VERCEL_TOKEN), using target.stagingUrl'} · tickets from ${env.ticketsFile ?? 'Jira'}`,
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

while (!stopping) {
  const worked = await workOnce(store, deps);
  if (!worked) await new Promise((resolve) => setTimeout(resolve, IDLE_MS));
}
store.close();
