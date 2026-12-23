import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { childEnv, runProcess, type ProcessRunner } from '@qa/engine';
import type { Entry } from './dataset';

/** The PR or one of its commits is gone (deleted repo, force-pushed SHA): the entry is skipped. */
export class PrUnavailableError extends Error {
  override name = 'PrUnavailableError';
}

export type FetchPr = (
  entry: Entry,
  workDir: string,
  /** Base commits whose changed files are needed, for co-change hints; 0: none. */
  historyDepth?: number,
) => Promise<{ diff: string; dir: string }>;

/** What GitHub and git say when a repo, PR or commit no longer exists. */
const GONE =
  /HTTP 40[46]|HTTP 422|Not Found|No commit found|not our ref|couldn't find remote ref|Repository not found|unable to read tree/i;

/** `gh` gets its own login and nothing else; its config folder is under the system variables. */
const ghEnv = () =>
  childEnv((name) => /^(GH_TOKEN|GITHUB_TOKEN|GH_HOST|GH_CONFIG_DIR)$/.test(name));

/**
 * git never prompts. With a token, GitHub requests carry it in an auth header set
 * through `GIT_CONFIG_*` variables: never in a URL, an argument or a git config file.
 */
export function gitEnv(token?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...childEnv(() => false), GIT_TERMINAL_PROMPT: '0' };
  if (!token) return env;
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return {
    ...env,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  };
}

/** The token `gh` is logged in with, for private repos; none when `gh` has no login. */
export async function githubToken(run: ProcessRunner = runProcess): Promise<string | undefined> {
  const output = await run('gh', ['auth', 'token'], {
    cwd: tmpdir(),
    env: ghEnv(),
    timeoutMs: 30_000,
  });
  const token = output.stdout.trim();
  return output.code === 0 && token ? token : undefined;
}

/**
 * The PR's diff between its fixed SHAs (cached in `<workDir>/<id>-<head>.diff`) and
 * its head checked out in `<workDir>/<id>/`. Fixed SHAs mean the input never changes.
 * Private repos (such as this repo's smoke entries) use `gh`'s login.
 */
export async function fetchPr(
  entry: Entry,
  workDir: string,
  historyDepth = 0,
  run: ProcessRunner = runProcess,
): Promise<{ diff: string; dir: string }> {
  await mkdir(workDir, { recursive: true });
  const diff = await fetchDiff(entry, workDir, run);
  const dir = path.join(workDir, entry.id);
  await checkout(entry, dir, historyDepth, run, await githubToken(run));
  return { diff, dir };
}

async function fetchDiff(entry: Entry, workDir: string, run: ProcessRunner): Promise<string> {
  const cached = path.join(workDir, `${entry.id}-${entry.headSha.slice(0, 12)}.diff`);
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
async function checkout(
  entry: Entry,
  dir: string,
  historyDepth: number,
  run: ProcessRunner,
  token?: string,
): Promise<void> {
  const env = gitEnv(token);
  const git = async (args: string[]) => {
    const output = await run('git', args, { cwd: dir, env, timeoutMs: 300_000 });
    check(output, `git ${args[0]} for ${entry.id}`, token);
    return output.stdout.trim();
  };
  const url = `https://github.com/${entry.repo}.git`;
  const reusable = async () => {
    if (!existsSync(path.join(dir, '.git'))) return false;
    const head = await git(['rev-parse', 'HEAD']).catch(() => '');
    // Checkouts made before symlinks were turned off are not reused.
    const links = await git(['config', 'core.symlinks']).catch(() => '');
    return head === entry.headSha && links === 'false';
  };
  if (!(await reusable())) {
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await git(['init', '-q']);
    // As in the worker's checkout: a PR's symlinks must not lead out of it.
    await git(['config', 'core.symlinks', 'false']);
    // Base too, so the context pack can read old versions with `git show`.
    await git(['fetch', '-q', '--depth', '1', url, entry.headSha, entry.baseSha]);
    await git(['checkout', '-q', entry.headSha]);
  }
  if (historyDepth < 2) return;
  const known = Number(await git(['rev-list', '--count', entry.baseSha]).catch(() => '0'));
  if (known > 1) return;
  // The same fetch as the worker's, and like there, a failure only means no hints.
  const depth = ['--filter=blob:none', '--depth', String(historyDepth)];
  await git(['fetch', '-q', ...depth, url, entry.baseSha]).catch(() => {});
}

function check(
  output: { code: number | null; stderr: string },
  what: string,
  token?: string,
): void {
  if (output.code === 0) return;
  const stderr = token ? output.stderr.replaceAll(token, '***') : output.stderr;
  const detail = stderr.trim().slice(-300);
  if (GONE.test(detail)) throw new PrUnavailableError(`${what}: ${detail}`);
  throw new Error(`${what} failed (exit ${output.code}): ${detail}`);
}
