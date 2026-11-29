import { assertSafeTarget, TargetError } from '@qa/engine';
import type { QaConfig } from '@qa/shared';
import type { WorkerEnv } from '../env';

/**
 * Which URL a PR's tests run against (QA-12): the Vercel preview of the PR's
 * commit, else target.stagingUrl, else skip. Production is refused unless
 * target.allowProduction is set.
 *
 * Vercel does not create GitHub deployments for this repo (checked in week 5),
 * so the preview comes from Vercel's API instead of deployment_status events.
 */

export type TestUrl = { url: string; source: 'preview' | 'staging' } | { skip: string };

type VercelSettings = NonNullable<WorkerEnv['vercel']>;

interface VercelDeployment {
  url: string;
  state?: string;
  readyState?: string;
  meta?: { githubCommitSha?: string };
}

export interface PreviewOptions {
  fetch?: typeof fetch;
  /** How long to wait for the commit's deployment to appear and finish building. */
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

const FAILED_STATES = new Set(['ERROR', 'CANCELED']);

/** The ready preview URL of `sha`, waiting while it builds. Undefined if there is none. */
export async function findPreviewUrl(
  sha: string,
  vercel: VercelSettings,
  {
    fetch: fetchFn = fetch,
    waitMs = 10 * 60_000,
    pollMs = 15_000,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log = () => {},
  }: PreviewOptions = {},
): Promise<string | undefined> {
  const url = new URL('https://api.vercel.com/v6/deployments');
  url.searchParams.set('projectId', vercel.project);
  // Ask for this commit only: a re-run of an older PR is past the latest deployments.
  url.searchParams.set('sha', sha);
  if (vercel.team) url.searchParams.set('slug', vercel.team);

  const deadline = Date.now() + waitMs;
  for (;;) {
    const response = await fetchFn(url, {
      headers: { Authorization: `Bearer ${vercel.token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(`Vercel API returned ${response.status} for project ${vercel.project}`);
    }
    const { deployments = [] } = (await response.json()) as { deployments?: VercelDeployment[] };
    const deployment = deployments.find((d) => d.meta?.githubCommitSha === sha);
    const state = deployment?.readyState ?? deployment?.state;

    if (deployment && state === 'READY') return `https://${deployment.url}`;
    if (deployment && state && FAILED_STATES.has(state)) {
      log(`Vercel deployment of ${sha.slice(0, 7)} ended in ${state}`);
      return undefined;
    }
    if (Date.now() + pollMs > deadline) return undefined;
    log(
      deployment
        ? `Vercel deployment of ${sha.slice(0, 7)} is ${state ?? 'not ready'}, waiting`
        : `No Vercel deployment of ${sha.slice(0, 7)} yet, waiting`,
    );
    await sleep(pollMs);
  }
}

export async function resolveTestUrl(
  sha: string,
  { vercel, target }: { vercel?: VercelSettings; target: QaConfig['target'] },
  options: PreviewOptions = {},
): Promise<TestUrl> {
  const preview = vercel ? await findPreviewUrl(sha, vercel, options) : undefined;
  const candidate = preview
    ? { url: preview, source: 'preview' as const }
    : target.stagingUrl
      ? { url: target.stagingUrl, source: 'staging' as const }
      : undefined;
  if (!candidate) {
    return { skip: 'no test URL: no Vercel preview for this commit and no target.stagingUrl' };
  }
  try {
    assertSafeTarget(candidate.url, target);
  } catch (error) {
    if (error instanceof TargetError) return { skip: error.message };
    throw error;
  }
  return candidate;
}
