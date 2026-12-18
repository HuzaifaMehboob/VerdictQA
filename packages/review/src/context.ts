import {
  buildReviewContext,
  coChangeHints,
  renderCoChange,
  type ChangedFile,
  type ContextReport,
  type ContextSource,
  type LineRange,
} from '@qa/context';
import type { McpServerConfig } from '@qa/engine';
import type { DiffFile } from './diff';
import type { Finding } from './findings';

/** The context pack's settings for one review (from the level profile). */
export interface ReviewContextOptions {
  source: ContextSource;
  /** Tokens per reviewer call for the diff and the packed context together. */
  maxTokens: number;
  callersPerSymbol: number;
  testsPerSymbol: number;
  /** Tokens for the repo map in the system prompt (indexed sources only); 0: none. */
  repoMapTokens?: number;
  /** Recent commits of the base (files each changed), for co-change hints; none: no hints. */
  history?: () => Promise<string[][]>;
  /** MCP servers the reviewer and verifier may call (the code graph's tools). */
  mcpServers?: Record<string, McpServerConfig>;
}

/** One reviewer call: its files (a large file may be one of several pieces) and its packed context. */
export interface ReviewPart {
  files: DiffFile[];
  context: string;
}

const NUMBERED = /^([+ ])(\d+)\||^-\|/;

/** Head-side lines the diff added, or removed next to, merged into ranges. */
export function touchedRanges(file: DiffFile): LineRange[] {
  const lines: number[] = [];
  let next = 1;
  for (const line of file.numbered.split('\n')) {
    const match = NUMBERED.exec(line);
    if (!match) continue;
    if (match[2] === undefined) {
      lines.push(next); // a removed line sits where the next kept line is
      continue;
    }
    const number = Number(match[2]);
    if (match[1] === '+') lines.push(number);
    next = number + 1;
  }
  const ranges: LineRange[] = [];
  for (const line of [...new Set(lines)].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && line <= last.end + 1) last.end = line;
    else ranges.push({ start: line, end: line });
  }
  return ranges;
}

/**
 * Cuts a file's numbered diff into pieces of at most `maxChars`, before a hunk
 * header (`@@`) when it can, so a large file is reviewed in parts instead of
 * skipped. Each piece keeps the file's path and status.
 */
export function splitLargeFile(file: DiffFile, maxChars: number): DiffFile[] {
  if (file.numbered.length <= maxChars) return [file];
  const pieces: string[][] = [];
  let current: string[] = [];
  let size = 0;
  for (const line of file.numbered.split('\n')) {
    const hunk = line.startsWith('@@');
    const full = size + line.length + 1 > maxChars;
    if (current.length && (full || (hunk && size > maxChars / 2))) {
      pieces.push(current);
      current = [];
      size = 0;
    }
    current.push(line);
    size += line.length + 1;
  }
  if (current.length) pieces.push(current);
  return pieces.map((lines) => ({ ...file, numbered: lines.join('\n') }));
}

/**
 * Plans the reviewer calls with the context pack: related files together, each
 * call with its packed code context, large files split into pieces.
 */
export async function planContextParts(
  files: DiffFile[],
  options: ReviewContextOptions,
  maxChunkChars: number,
): Promise<{ parts: ReviewPart[]; repoMap: string; coChange: string; report: ContextReport }> {
  const changed: ChangedFile[] = files.map((file) => ({
    path: file.path,
    ...(file.oldPath && { oldPath: file.oldPath }),
    status: file.status,
    touched: touchedRanges(file),
    size: file.numbered.length,
  }));
  const { clusters, repoMap, report } = await buildReviewContext({
    files: changed,
    source: options.source,
    limits: {
      maxTokens: options.maxTokens,
      maxClusterSize: maxChunkChars,
      callersPerSymbol: options.callersPerSymbol,
      testsPerSymbol: options.testsPerSymbol,
      repoMapTokens: options.repoMapTokens ?? 0,
    },
  });
  const byPath = new Map(files.map((file) => [file.path, file]));
  const parts = clusters.flatMap(({ cluster, rendered }): ReviewPart[] => {
    const inCluster = cluster.paths.map((path) => byPath.get(path)!);
    if (cluster.reason !== 'oversize') return [{ files: inCluster, context: rendered }];
    return splitLargeFile(inCluster[0]!, maxChunkChars).map((piece) => ({
      files: [piece],
      context: rendered,
    }));
  });
  const coChange = options.history
    ? renderCoChange(
        coChangeHints(
          await options.history().catch(() => []),
          files.map((file) => file.path),
        ),
      )
    : '';
  return { parts, repoMap, coChange, report };
}

/** Most cited lines shown to the verifier per finding, and in all. */
const CITED_LINES = 40;
const CITED_CHARS = 6000;

/**
 * The code each finding's evidence points to, read from the head commit, for the
 * verifier: it checks what the reviewer read instead of searching again.
 */
export async function citedCode(findings: Finding[], source: ContextSource): Promise<string[]> {
  let budget = CITED_CHARS;
  const out: string[] = [];
  for (const finding of findings) {
    const parts: string[] = [];
    for (const cite of finding.evidence ?? []) {
      const end = Math.min(cite.end, cite.start + CITED_LINES - 1);
      const snippet = await source.snippet('head', cite.path, { start: cite.start, end });
      if (!snippet || snippet.text.length > budget) continue;
      budget -= snippet.text.length;
      parts.push(
        `--- ${snippet.path}:${snippet.range.start}-${snippet.range.end}\n${snippet.text}`,
      );
    }
    out.push(parts.join('\n'));
  }
  return out;
}
