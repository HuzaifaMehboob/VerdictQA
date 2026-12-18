import { changedSymbols } from './changed-symbols.js';
import { clusterFiles, type ImportLink, type ReviewCluster } from './cluster.js';
import { collectItems, type CollectLimits } from './collect.js';
import { packContext, type PackedContext } from './packer.js';
import type { ContextSource } from './ports.js';
import { renderContext } from './render.js';
import { charsToTokens, estimateTokens, type TokenCounter } from './tokens.js';
import type { ChangedFile, ChangedSymbol, FileOutline } from './types.js';

export interface ContextLimits extends CollectLimits {
  /** Tokens per reviewer call for the diff and the context together. */
  maxTokens: number;
  /** Characters of numbered diff per reviewer call (the cluster limit). */
  maxClusterSize: number;
  /** Tokens for the repo map (sources that have one); 0 or missing: no map. */
  repoMapTokens?: number;
}

export interface ClusterContext {
  cluster: ReviewCluster;
  packed: PackedContext;
  /** Prompt sections for this cluster; empty when nothing was packed. */
  rendered: string;
}

/** What the pack did, for logs and the eval harness. */
export interface ContextReport {
  clusters: number;
  changedSymbols: number;
  itemsKept: number;
  itemsDropped: number;
  tokens: number;
  /** Links between changed files found through files they share (indexed sources only). */
  sharedLinks: number;
  /** Steps that failed and were skipped; the review still runs. */
  warnings: string[];
  ms: number;
}

export interface BuildContextInput {
  /** Changed files in review order (most important first). */
  files: ChangedFile[];
  source: ContextSource;
  limits: ContextLimits;
  count?: TokenCounter;
}

/**
 * Groups the changed files into reviewer calls and packs each call's code
 * context: changed signatures, callers, types and tests, within its token budget.
 * Never throws for a context problem: it records a warning and packs less.
 */
export async function buildReviewContext({
  files,
  source,
  limits,
  count = estimateTokens,
}: BuildContextInput): Promise<{
  clusters: ClusterContext[];
  /** A short map of the code around the change, for the whole review; empty without one. */
  repoMap: string;
  report: ContextReport;
}> {
  const started = performance.now();
  const warnings: string[] = [];
  const outlines = await readOutlines(files, source, warnings);

  const symbols = new Map<string, ChangedSymbol[]>();
  for (const file of files) {
    const { base, head } = outlines.get(file.path) ?? { base: null, head: null };
    symbols.set(file.path, changedSymbols(file, base, head));
  }
  const shared = await sharedLinks(files, source, warnings);
  const clusters = clusterFiles(
    files,
    [...importLinks(files, outlines), ...shared],
    limits.maxClusterSize,
  );
  const repoMap = await mapOf(files, source, limits.repoMapTokens ?? 0, warnings);

  const out: ClusterContext[] = [];
  for (const cluster of clusters) {
    const inCluster = cluster.paths.flatMap((path) => symbols.get(path) ?? []);
    const heads = cluster.paths.flatMap((path) => outlines.get(path)?.head ?? []);
    const diffChars = files
      .filter((file) => cluster.paths.includes(file.path))
      .reduce((total, file) => total + file.size, 0);
    const budget = Math.max(0, limits.maxTokens - charsToTokens(diffChars));
    let packed: PackedContext = { items: [], tokens: 0, dropped: [] };
    try {
      packed = packContext(await collectItems(inCluster, heads, source, limits), budget, count);
    } catch (error) {
      warnings.push(`context for ${cluster.id}: ${message(error)}`);
    }
    out.push({ cluster, packed, rendered: renderContext(packed.items) });
  }

  return {
    clusters: out,
    repoMap,
    report: {
      clusters: out.length,
      changedSymbols: [...symbols.values()].reduce((total, list) => total + list.length, 0),
      itemsKept: out.reduce((total, c) => total + c.packed.items.length, 0),
      itemsDropped: out.reduce((total, c) => total + c.packed.dropped.length, 0),
      tokens: out.reduce((total, c) => total + c.packed.tokens, 0),
      sharedLinks: shared.length,
      warnings,
      ms: Math.round(performance.now() - started),
    },
  };
}

async function readOutlines(
  files: ChangedFile[],
  source: ContextSource,
  warnings: string[],
): Promise<Map<string, { base: FileOutline | null; head: FileOutline | null }>> {
  const read = async (file: ChangedFile) => {
    try {
      const [base, head] = await Promise.all([
        file.status === 'added' ? null : source.outline('base', file.oldPath ?? file.path),
        file.status === 'deleted' ? null : source.outline('head', file.path),
      ]);
      return [file.path, { base, head }] as const;
    } catch (error) {
      warnings.push(`outline of ${file.path}: ${message(error)}`);
      return [file.path, { base: null, head: null }] as const;
    }
  };
  return new Map(await Promise.all(files.map(read)));
}

/** Imports between the changed files, from their head versions. */
function importLinks(
  files: ChangedFile[],
  outlines: Map<string, { head: FileOutline | null }>,
): ImportLink[] {
  const changed = new Set(files.map((file) => file.path));
  return files.flatMap((file) =>
    (outlines.get(file.path)?.head?.imports ?? [])
      .filter((edge) => edge.toPath !== undefined && changed.has(edge.toPath))
      .map((edge) => ({ from: file.path, to: edge.toPath! })),
  );
}

/** A file shared by more changed files than this is a hub (utils, types): it links nothing. */
const MAX_SHARERS = 5;

/**
 * Changed files that do not import each other but import, or are imported by,
 * the same unchanged file: they likely belong together. Needs a source with `neighbors`.
 */
async function sharedLinks(
  files: ChangedFile[],
  source: ContextSource,
  warnings: string[],
): Promise<ImportLink[]> {
  if (!source.neighbors) return [];
  const changed = new Set(files.map((file) => file.path));
  const sharers = new Map<string, string[]>();
  const links: ImportLink[] = [];
  for (const file of files) {
    try {
      for (const neighbor of await source.neighbors(file.path)) {
        if (changed.has(neighbor)) links.push({ from: file.path, to: neighbor });
        else sharers.set(neighbor, [...(sharers.get(neighbor) ?? []), file.path]);
      }
    } catch (error) {
      warnings.push(`neighbors of ${file.path}: ${message(error)}`);
    }
  }
  for (const paths of sharers.values()) {
    if (paths.length < 2 || paths.length > MAX_SHARERS) continue;
    for (let i = 1; i < paths.length; i++) links.push({ from: paths[0]!, to: paths[i]! });
  }
  return links;
}

async function mapOf(
  files: ChangedFile[],
  source: ContextSource,
  maxTokens: number,
  warnings: string[],
): Promise<string> {
  if (!source.repoMap || maxTokens <= 0) return '';
  try {
    return await source.repoMap(
      files.map((file) => file.path),
      maxTokens,
    );
  } catch (error) {
    warnings.push(`repo map: ${message(error)}`);
    return '';
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
