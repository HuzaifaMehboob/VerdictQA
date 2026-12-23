import { mkdir } from 'node:fs/promises';
import { childEnv, runProcess, type ProcessRunner } from '@qa/engine';

export interface CheckoutOptions {
  /** owner/name */
  repo: string;
  /** The commit to check out (the PR's head). */
  sha: string;
  /** The PR's base commit, fetched too (not checked out) so its files can be read with `git show`. */
  baseSha?: string;
  /** A short-lived installation token. */
  token: string;
  /** An empty folder to check the commit out into. */
  dir: string;
  /**
   * Commits of the base's history to fetch too, without file contents
   * (`--filter=blob:none`), for co-change hints. Best effort: a failure is ignored.
   */
  historyDepth?: number;
  run?: ProcessRunner;
}

/**
 * git's environment: system variables only (none of the app's secrets), no prompts,
 * and the token in a github.com auth header set through `GIT_CONFIG_*` variables,
 * so it is never in an argument (visible in the process list), a remote URL or the clone's config.
 */
export function gitAuthEnv(token: string): NodeJS.ProcessEnv {
  const auth = Buffer.from(`x-access-token:${token}`).toString('base64');
  return {
    ...childEnv(() => false),
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${auth}`,
  };
}

/**
 * Checks out one commit of a repo, shallowly (no history), for the code reviewer to read.
 * With `baseSha`, the base commit is fetched in the same request, so the reviewer
 * and the context pack can compare a file's old and new versions.
 */
export async function checkoutCommit({
  repo,
  sha,
  baseSha,
  token,
  dir,
  historyDepth,
  run = runProcess,
}: CheckoutOptions): Promise<void> {
  await mkdir(dir, { recursive: true });
  const env = gitAuthEnv(token);
  const git = async (args: string[], name: string) => {
    const result = await run('git', args, { cwd: dir, env, timeoutMs: 120_000 });
    if (result.code !== 0) {
      const detail = result.stderr.replaceAll(token, '***').trim().slice(-300);
      throw new Error(`git ${name} failed for ${repo}: ${detail}`);
    }
  };
  const shas = baseSha && baseSha !== sha ? [sha, baseSha] : [sha];
  await git(['init', '-q'], 'init');
  // The PR's symlinks become small text files holding the target's path, so nothing
  // that reads the checkout (the reviewer's Read tool included) can be led out of it.
  await git(['config', 'core.symlinks', 'false'], 'config');
  await git(['fetch', '-q', '--depth', '1', `https://github.com/${repo}.git`, ...shas], 'fetch');
  await git(['checkout', '-q', sha], 'checkout');
  if (baseSha && historyDepth && historyDepth > 1) {
    const url = `https://github.com/${repo}.git`;
    const args = [
      'fetch',
      '-q',
      '--filter=blob:none',
      '--depth',
      String(historyDepth),
      url,
      baseSha,
    ];
    await git(args, 'history fetch').catch(() => {}); // history only adds hints
  }
}
