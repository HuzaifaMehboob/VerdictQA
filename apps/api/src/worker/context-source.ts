import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isIndexable, TreeSitterIndexer, type ContextSource } from '@qa/context';
import { childEnv, runProcess, type ProcessRunner } from '@qa/engine';
import { IndexSource, indexCommit, type GraphStore } from '@qa/graph';
import { gitContextSource, gitRepoReader, type GitSourceOptions } from '@qa/review';

/** The code graph for the worker: the store, and the repo's id in it. */
export interface GraphDeps {
  store: GraphStore;
  repoId: (repo: string, installationId: number) => number;
}

/** Folders never indexed: generated, vendored or built code. */
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  '.next',
  'out',
  'coverage',
  'vendor',
  '.git',
]);
/** Above these, the index is skipped and the review uses the search-based source. */
export const MAX_INDEX_FILES = 20_000;
export const MAX_INDEX_BYTES = 100 * 1024 * 1024;

export class TooLargeToIndexError extends Error {
  override name = 'TooLargeToIndexError';
}

/**
 * Every indexable file of a commit that is already in the clone (the PR's base),
 * written out with a separate index file into a temporary folder, so the
 * checkout the reviewer reads is not touched. The folder is removed afterwards.
 */
export async function readCommitFiles(
  repoDir: string,
  sha: string,
  run: ProcessRunner = runProcess,
): Promise<Map<string, string>> {
  const work = await mkdtemp(path.join(tmpdir(), 'qa-base-'));
  try {
    const tree = path.join(work, 'tree');
    await mkdir(tree);
    const output = await run('git', [`--work-tree=${tree}`, 'checkout', sha, '--', '.'], {
      cwd: repoDir,
      env: {
        ...childEnv(() => false),
        GIT_TERMINAL_PROMPT: '0',
        GIT_INDEX_FILE: path.join(work, 'index'),
      },
      timeoutMs: 120_000,
    });
    if (output.code !== 0)
      throw new Error(
        `git checkout of ${sha.slice(0, 7)} failed: ${output.stderr.trim().slice(-200)}`,
      );
    return await readTree(tree);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function readTree(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  let bytes = 0;
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(absolute);
        continue;
      }
      const relative = path.relative(root, absolute).split(path.sep).join('/');
      if (!entry.isFile() || !isIndexable(relative) || /\.min\.[cm]?js$/.test(relative)) continue;
      bytes += (await stat(absolute)).size;
      if (files.size >= MAX_INDEX_FILES || bytes > MAX_INDEX_BYTES) {
        throw new TooLargeToIndexError(`over ${MAX_INDEX_FILES} files or ${MAX_INDEX_BYTES} bytes`);
      }
      files.set(relative, await readFile(absolute, 'utf8'));
    }
  };
  await walk(root);
  return files;
}

export interface ContextSourceInput extends GitSourceOptions {
  repo: string;
  installationId: number;
  /** Paths the PR changes. */
  changedPaths: string[];
  graph?: GraphDeps;
  log: (line: string) => void;
}

/**
 * The context pack's source for one review: the code graph of the PR's base,
 * brought up to date incrementally, when the worker has a graph; otherwise, or
 * if indexing fails, the search-based source over the checkout.
 */
export async function reviewContextSource(input: ContextSourceInput): Promise<ContextSource> {
  const search = gitContextSource(input);
  if (!input.graph) return search;
  try {
    const repoId = input.graph.repoId(input.repo, input.installationId);
    const files = await readCommitFiles(input.repoDir, input.baseSha, input.run);
    const indexer = new TreeSitterIndexer();
    try {
      const result = await indexCommit({
        store: input.graph.store,
        repoId,
        commitSha: input.baseSha,
        files,
        indexer,
      });
      input.log(
        `index: ${result.mode}, ${result.indexed} file(s) parsed, ${result.removed} removed, ${result.ms}ms`,
      );
    } finally {
      await indexer.dispose?.();
    }
    return new IndexSource({
      store: input.graph.store,
      repoId,
      reader: gitRepoReader(input),
      head: search,
      changedPaths: new Set(input.changedPaths),
    });
  } catch (error) {
    input.log(
      `index unavailable, using search: ${error instanceof Error ? error.message : String(error)}`,
    );
    return search;
  }
}
