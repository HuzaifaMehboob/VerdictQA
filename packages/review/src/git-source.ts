import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  FallbackSource,
  TreeSitterIndexer,
  type CodeSearch,
  type ContextSource,
  type RepoReader,
  type Rev,
  type SearchHit,
} from '@qa/context';
import { childEnv, runProcess, type ProcessRunner } from '@qa/engine';

export interface GitSourceOptions {
  /** The PR's head commit, checked out. */
  repoDir: string;
  /** The PR's base commit, fetched into the same clone (see `checkoutCommit`). */
  baseSha: string;
  run?: ProcessRunner;
}

const gitEnv = () => ({ ...childEnv(() => false), GIT_TERMINAL_PROMPT: '0' });

/**
 * Reads head from the checkout and base with `git show`; never outside the repo.
 * A PR controls its own files, so a symlink in it is followed only when its target
 * is inside the checkout: one to `/etc/passwd` or the App's key reads as missing.
 */
export function gitRepoReader({
  repoDir,
  baseSha,
  run = runProcess,
}: GitSourceOptions): RepoReader {
  const root = path.resolve(repoDir);
  const inside = (file: string, folder: string) => file.startsWith(`${folder}${path.sep}`);
  const cache = new Map<string, Promise<string | null>>();
  // Resolved once: the checkout itself may sit behind a symlink (macOS's /tmp does).
  let realRoot: Promise<string> | undefined;
  const readHead = async (absolute: string): Promise<string | null> => {
    try {
      const target = await realpath(absolute);
      return inside(target, await (realRoot ??= realpath(root)))
        ? await readFile(target, 'utf8')
        : null;
    } catch {
      return null;
    }
  };
  const read = async (rev: Rev, file: string): Promise<string | null> => {
    const absolute = path.resolve(root, file);
    if (!inside(absolute, root)) return null;
    if (rev === 'head') return readHead(absolute);
    const relative = path.relative(root, absolute).split(path.sep).join('/');
    const output = await run('git', ['show', `${baseSha}:${relative}`], {
      cwd: root,
      env: gitEnv(),
      timeoutMs: 30_000,
    });
    return output.code === 0 ? output.stdout : null;
  };
  return {
    readFile: (rev, file) => {
      const key = `${rev}:${file}`;
      let text = cache.get(key);
      if (!text) {
        text = read(rev, file);
        cache.set(key, text);
      }
      return text;
    },
  };
}

/** Whole-word, fixed-string search of the checkout with `git grep` (no extra tool to install). */
export function gitCodeSearch({
  repoDir,
  run = runProcess,
}: Omit<GitSourceOptions, 'baseSha'>): CodeSearch {
  return {
    findWord: async (word, { limit, exclude = [] }) => {
      const output = await run(
        'git',
        ['grep', '-n', '-w', '-F', '-I', '--no-color', '--full-name', '-e', word],
        { cwd: repoDir, env: gitEnv(), timeoutMs: 30_000 },
      );
      // Exit 1 means no match.
      if (output.code !== 0) return [];
      const skip = new Set(exclude);
      const hits: SearchHit[] = [];
      for (const line of output.stdout.split('\n')) {
        const match = /^(.+?):(\d+):/.exec(line);
        if (!match || skip.has(match[1]!)) continue;
        hits.push({ path: match[1]!, line: Number(match[2]) });
        if (hits.length >= limit) break;
      }
      return hits;
    },
  };
}

/**
 * The files each of the base's last `commits` commits changed, newest first.
 * Empty when the clone has no history (a failure is not an error: hints are optional).
 */
export async function gitHistory({
  repoDir,
  baseSha,
  commits,
  run = runProcess,
}: GitSourceOptions & { commits: number }): Promise<string[][]> {
  const output = await run(
    'git',
    ['log', '--no-renames', '--name-only', '--format=%x00', '-n', String(commits), baseSha],
    { cwd: repoDir, env: gitEnv(), timeoutMs: 60_000 },
  );
  if (output.code !== 0) return [];
  return output.stdout
    .split('\0')
    .map((block) =>
      block
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean),
    )
    .filter((files) => files.length > 0);
}

/** The Phase 1 context source for a checked-out PR: tree-sitter outlines and `git grep` callers. */
export function gitContextSource(options: GitSourceOptions): ContextSource {
  return new FallbackSource({
    reader: gitRepoReader(options),
    search: gitCodeSearch(options),
    indexer: new TreeSitterIndexer(),
  });
}
