import { mkdir } from 'node:fs/promises';
import { runProcess, type ProcessRunner } from '@qa/engine';

export interface CheckoutOptions {
  /** owner/name */
  repo: string;
  sha: string;
  /** A short-lived installation token. */
  token: string;
  /** An empty folder to check the commit out into. */
  dir: string;
  run?: ProcessRunner;
}

/**
 * Checks out one commit of a repo, shallowly (only that commit, no history),
 * for the code reviewer to read. The token goes in a header for each fetch,
 * never into the clone's git config or a remote URL.
 */
export async function checkoutCommit({
  repo,
  sha,
  token,
  dir,
  run = runProcess,
}: CheckoutOptions): Promise<void> {
  await mkdir(dir, { recursive: true });
  const auth = Buffer.from(`x-access-token:${token}`).toString('base64');
  const git = async (args: string[], name: string) => {
    const result = await run('git', args, { cwd: dir, timeoutMs: 120_000 });
    if (result.code !== 0) {
      throw new Error(`git ${name} failed for ${repo}: ${result.stderr.trim().slice(-300)}`);
    }
  };
  await git(['init', '-q'], 'init');
  await git(
    [
      '-c',
      `http.extraHeader=AUTHORIZATION: basic ${auth}`,
      'fetch',
      '-q',
      '--depth',
      '1',
      `https://github.com/${repo}.git`,
      sha,
    ],
    'fetch',
  );
  await git(['checkout', '-q', 'FETCH_HEAD'], 'checkout');
}
