import type { DiffFile } from './diff';
import { matchesAny } from './glob';

/**
 * Decides, before any model call, which changed files are worth reviewing.
 * Lockfiles, build output, snapshots, minified and binary files cost tokens
 * and never hold a reviewable mistake; deleted files leave no line to comment on.
 */

const IGNORED: { pattern: RegExp; reason: string }[] = [
  {
    pattern:
      /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|composer\.lock|Gemfile\.lock|go\.sum|uv\.lock)$/,
    reason: 'lockfile',
  },
  {
    pattern: /(^|\/)(dist|build|out|\.next|coverage|node_modules|vendor)\//,
    reason: 'build output or dependencies',
  },
  { pattern: /(\.min\.(js|css)|\.map)$/, reason: 'minified or source map' },
  { pattern: /(\.snap$|(^|\/)__snapshots__\/)/, reason: 'snapshot' },
  { pattern: /(^|\/)(generated|__generated__)\/|\.generated\./, reason: 'generated code' },
  { pattern: /^\.verdictqa\//, reason: 'review rules' },
];

export interface SkippedFile {
  path: string;
  reason: string;
}

export interface GatedFiles {
  files: DiffFile[];
  skipped: SkippedFile[];
}

/** `ignorePaths` are the repo's own globs from its review settings. */
export function gateFiles(files: DiffFile[], ignorePaths: string[] = []): GatedFiles {
  const kept: DiffFile[] = [];
  const skipped: SkippedFile[] = [];
  for (const file of files) {
    const ignored = IGNORED.find(({ pattern }) => pattern.test(file.path));
    if (ignored) skipped.push({ path: file.path, reason: ignored.reason });
    else if (matchesAny(file.path, ignorePaths)) {
      skipped.push({ path: file.path, reason: 'ignored in the review settings' });
    } else if (file.binary) skipped.push({ path: file.path, reason: 'binary' });
    else if (file.status === 'deleted') skipped.push({ path: file.path, reason: 'deleted' });
    else if (file.commentable.size === 0)
      skipped.push({ path: file.path, reason: 'no changed lines' });
    else kept.push(file);
  }
  return { files: kept, skipped };
}

/**
 * Groups files into chunks of at most `maxChars` of numbered diff, so each
 * model call reads a bounded amount. A single file over the limit is skipped:
 * reviewing a fraction of it would miss more than it finds.
 */
export function chunkFiles(
  files: DiffFile[],
  maxChars: number,
): { chunks: DiffFile[][]; skipped: SkippedFile[] } {
  const chunks: DiffFile[][] = [];
  const skipped: SkippedFile[] = [];
  let current: DiffFile[] = [];
  let size = 0;
  for (const file of files) {
    const length = file.numbered.length;
    if (length > maxChars) {
      skipped.push({ path: file.path, reason: 'too large to review in one pass' });
      continue;
    }
    if (size + length > maxChars && current.length > 0) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(file);
    size += length;
  }
  if (current.length > 0) chunks.push(current);
  return { chunks, skipped };
}
