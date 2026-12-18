import { createHash } from 'node:crypto';
import type { Indexer } from '@qa/context';
import type { GraphStore } from './core/store.js';

export interface IndexCommitInput {
  store: GraphStore;
  repoId: number;
  commitSha: string;
  /** Every indexable file of the commit: repo-relative path → content. */
  files: Map<string, string>;
  indexer: Indexer;
}

export interface IndexCommitResult {
  /** full: the repo had no index yet; incremental: only changed files were read. */
  mode: 'full' | 'incremental';
  indexed: number;
  removed: number;
  ms: number;
}

const hashOf = (content: string) => createHash('sha256').update(content).digest('hex');

/**
 * Brings the repo's index up to `commitSha`: only files whose content hash
 * differs from the stored one are parsed again, files gone from the commit are
 * removed, the rest stays as it is. Safe to run on every review.
 */
export async function indexCommit({
  store,
  repoId,
  commitSha,
  files,
  indexer,
}: IndexCommitInput): Promise<IndexCommitResult> {
  const started = performance.now();
  const stored = await store.getFileHashes(repoId);
  const changed = [...files.keys()].filter((path) => stored.get(path) !== hashOf(files.get(path)!));
  const removed = [...stored.keys()].filter((path) => !files.has(path));
  if (changed.length > 0 || removed.length > 0) {
    const batch = await indexer.index({
      repoRoot: '',
      paths: changed.sort(),
      readFile: async (path) => {
        const content = files.get(path);
        if (content === undefined) throw new Error(`${path} is not in ${commitSha.slice(0, 7)}`);
        return content;
      },
    });
    await store.applyBatch(repoId, commitSha, { ...batch, removedPaths: removed.sort() });
  }
  return {
    mode: stored.size === 0 ? 'full' : 'incremental',
    indexed: changed.length,
    removed: removed.length,
    ms: Math.round(performance.now() - started),
  };
}
