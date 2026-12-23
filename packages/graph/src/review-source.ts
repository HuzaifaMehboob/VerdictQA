import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isIndexable, TreeSitterIndexer, type ContextSource } from '@qa/context';
import { childEnv, runProcess, type McpServerConfig, type ProcessRunner } from '@qa/engine';
import { gitContextSource, gitRepoReader, isOutputPath, type GitSourceOptions } from '@qa/review';
import { IndexSource } from './context/index-source.js';
import type { GraphStore } from './core/store.js';
import { indexCommit } from './index-commit.js';

/** The code graph's MCP server: its tools reach the reviewer as `mcp__verdictqa-index__<tool>`. */
export const INDEX_MCP_NAME = 'verdictqa-index';

/** The code graph for the worker: the store, and the repo's id in it. */
export interface GraphDeps {
  store: GraphStore;
  repoId: (repo: string, installationId: number) => number;
  /** With these, the reviewer also gets the graph as MCP tools (see `indexMcpServer`). */
  mcp?: { dbPath: string; root: string };
}

/** The context source for a review, and the MCP servers its reviewer calls may use. */
export interface ReviewContextSource {
  source: ContextSource;
  mcpServers?: Record<string, McpServerConfig>;
}

/**
 * The code-graph MCP server for one review: runs `index-mcp/main.ts` with tsx,
 * read-only, scoped to the repo id, the checkout and the base commit.
 */
export function indexMcpServer(input: {
  root: string;
  dbPath: string;
  repoId: number;
  repoDir: string;
  baseSha: string;
  changedPaths: string[];
}): Record<string, McpServerConfig> {
  return {
    [INDEX_MCP_NAME]: {
      command: process.execPath,
      args: [
        path.join(input.root, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
        path.join(input.root, 'apps', 'api', 'src', 'index-mcp', 'main.ts'),
      ],
      env: {
        QA_DB_PATH: input.dbPath,
        INDEX_REPO_ID: String(input.repoId),
        INDEX_REPO_DIR: input.repoDir,
        INDEX_BASE_SHA: input.baseSha,
        INDEX_CHANGED: JSON.stringify(input.changedPaths),
      },
    },
  };
}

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
      const relative = path.relative(root, absolute).split(path.sep).join('/');
      if (entry.isDirectory()) {
        // The same folders the review skips: built, vendored or generated code.
        if (entry.name !== '.git' && !isOutputPath(`${relative}/`)) await walk(absolute);
        continue;
      }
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
export async function reviewContextSource(input: ContextSourceInput): Promise<ReviewContextSource> {
  const search = gitContextSource(input);
  if (!input.graph) return { source: search };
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
    const source = new IndexSource({
      store: input.graph.store,
      repoId,
      reader: gitRepoReader(input),
      head: search,
      changedPaths: new Set(input.changedPaths),
    });
    const { mcp } = input.graph;
    if (!mcp) return { source };
    const servers = indexMcpServer({
      ...mcp,
      repoId,
      repoDir: input.repoDir,
      baseSha: input.baseSha,
      changedPaths: input.changedPaths,
    });
    return { source, mcpServers: servers };
  } catch (error) {
    input.log(
      `index unavailable, using search: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { source: search };
  }
}
