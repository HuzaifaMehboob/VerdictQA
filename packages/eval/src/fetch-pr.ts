import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { childEnv, runProcess, type ProcessRunner } from '@qa/engine';
import type { Entry } from './dataset';

/** The PR or one of its commits is gone (deleted repo, force-pushed SHA): the entry is skipped. */
export class PrUnavailableError extends Error {
  override name = 'PrUnavailableError';
}

export type FetchPr = (entry: Entry, workDir: string) => Promise<{ diff: string; dir: string }>;

/** What GitHub and git say when a repo, PR or commit no longer exists. */
const GONE =
  /HTTP 40[46]|HTTP 422|Not Found|No commit found|not our ref|couldn't find remote ref|Repository not found|unable to read tree/i;

/** `gh` gets its own login and nothing else; its config folder is under the system variables. */
const ghEnv = () =>
  childEnv((name) => /^(GH_TOKEN|GITHUB_TOKEN|GH_HOST|GH_CONFIG_DIR)$/.test(name));

/** A public repo needs no token; never prompt for one. */
const gitEnv = () => ({ ...childEnv(() => false), GIT_TERMINAL_PROMPT: '0' });

/**
 * The PR's diff between its fixed SHAs (cached in `<workDir>/<id>.diff`) and
 * its head checked out in `<workDir>/<id>/`. Fixed SHAs mean the input never changes.
 */
export async function fetchPr(
  entry: Entry,
  workDir: string,
  run: ProcessRunner = runProcess,
): Promise<{ diff: string; dir: string }> {
  await mkdir(workDir, { recursive: true });
  const diff = await fetchDiff(entry, workDir, run);
  const dir = path.join(workDir, entry.id);
  await checkout(entry, dir, run);
  return { diff, dir };
}

async function fetchDiff(entry: Entry, workDir: string, run: ProcessRunner): Promise<string> {
  const cached = path.join(workDir, `${entry.id}.diff`);
  if (existsSync(cached)) return readFile(cached, 'utf8');
  const output = await run(
    'gh',
    [
      'api',
      '-H',
      'Accept: application/vnd.github.diff',
      `repos/${entry.repo}/compare/${entry.baseSha}...${entry.headSha}`,
    ],
    { cwd: workDir, env: ghEnv(), timeoutMs: 120_000 },
  );
  check(output, `gh api compare for ${entry.id}`);
  await writeFile(cached, output.stdout);
  return output.stdout;
}

/** Reuses a checkout already at the head SHA; otherwise starts over in an empty folder. */
async function checkout(entry: Entry, dir: string, run: ProcessRunner): Promise<void> {
  const git = async (args: string[]) => {
    const output = await run('git', args, { cwd: dir, env: gitEnv(), timeoutMs: 300_000 });
    check(output, `git ${args[0]} for ${entry.id}`);
    return output.stdout.trim();
  };
  if (existsSync(path.join(dir, '.git'))) {
    const head = await git(['rev-parse', 'HEAD']).catch(() => '');
    if (head === entry.headSha) return;
    await rm(dir, { recursive: true, force: true });
  }
  await mkdir(dir, { recursive: true });
  await git(['init', '-q']);
  await git(['fetch', '-q', '--depth', '1', `https://github.com/${entry.repo}.git`, entry.headSha]);
  await git(['checkout', '-q', 'FETCH_HEAD']);
}

function check(output: { code: number | null; stderr: string }, what: string): void {
  if (output.code === 0) return;
  const detail = output.stderr.trim().slice(-300);
  if (GONE.test(detail)) throw new PrUnavailableError(`${what}: ${detail}`);
  throw new Error(`${what} failed (exit ${output.code}): ${detail}`);
}
