import type { DiffFile } from './diff';
import { matchesAny } from './glob';

/**
 * Decides, before any model call, which changed files are worth reviewing.
 * Lockfiles, build output, snapshots, minified and binary files cost tokens
 * and never hold a reviewable mistake. A deleted file leaves no line to comment
 * on, but what it declared may still be used, so its declarations are kept.
 */

const IGNORED: { pattern: RegExp; reason: string }[] = [
  {
    pattern:
      /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|composer\.lock|Gemfile\.lock|go\.sum|uv\.lock)$/,
    reason: 'lockfile',
  },
  { pattern: /(\.min\.(js|css)|\.map)$/, reason: 'minified or source map' },
  { pattern: /(\.snap$|(^|\/)__snapshots__\/)/, reason: 'snapshot' },
  { pattern: /(^|\/)(generated|__generated__)\/|\.generated\./, reason: 'generated code' },
  { pattern: /^\.verdictqa\//, reason: 'review rules' },
];

/** Folders that never hold a team's own source, wherever they are. */
const OUTPUT = /(^|\/)(dist|\.next|coverage|node_modules|vendor)\//;
/** `build/` and `out/` are also ordinary source folder names (`src/build/`, `packages/build/`). */
const SOURCE_PARENT =
  /(^|\/)(src|source|lib|app|internal|cmd|pkg|test|tests)\/|^(packages|apps|libs|modules|services|tools|scripts)\/$/;

/** Whether a path is build output or a dependency: never reviewed, never indexed. */
export function isOutputPath(path: string): boolean {
  if (OUTPUT.test(path)) return true;
  const parent = /^((?:[^/]+\/)*?)(?:build|out)\//.exec(path)?.[1];
  return parent !== undefined && !SOURCE_PARENT.test(parent);
}

/** A line that declares something other code can use, in the common languages. */
const DECLARATION =
  /^(?:export\b|module\.exports\b|exports\.|(?:public|pub|protected|abstract|async|default|static|final|open|data)\b|(?:function|class|interface|type|enum|struct|trait|module|namespace|def|func|fn|const|let|var)\s)|^\s{1,4}(?:def|func|fn|public|pub)\s/;
const MAX_DECLARATIONS = 40;

/**
 * A deleted code file cut down to the lines that declared something, so the
 * reviewer can check nothing still uses them; undefined when there are none.
 */
function declarationsOf(file: DiffFile): DiffFile | undefined {
  if (LOW_PRIORITY.test(file.path)) return undefined;
  const lines = file.numbered
    .split('\n')
    .filter((line) => line.startsWith('-|') && DECLARATION.test(line.slice(2)));
  return lines.length > 0
    ? { ...file, numbered: lines.slice(0, MAX_DECLARATIONS).join('\n') }
    : undefined;
}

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
    else if (isOutputPath(file.path))
      skipped.push({ path: file.path, reason: 'build output or dependencies' });
    else if (matchesAny(file.path, ignorePaths)) {
      skipped.push({ path: file.path, reason: 'ignored in the review settings' });
    } else if (file.binary) skipped.push({ path: file.path, reason: 'binary' });
    else if (file.status === 'deleted') {
      const declared = declarationsOf(file);
      if (declared) kept.push(declared);
      else skipped.push({ path: file.path, reason: 'deleted' });
    } else if (file.commentable.size === 0)
      skipped.push({ path: file.path, reason: 'no changed lines' });
    else kept.push(file);
  }
  return { files: kept, skipped };
}

/** A `className=` or `class=` attribute with a quoted, template or `{…}` value. */
const CLASS_ATTRIBUTE = /\b(?:className|class)=(?:"[^"]*"|'[^']*'|\{`[^`]*`\}|\{[^{}]*\})/g;

/**
 * Drops hunks whose only change is a `className`/`class` value (2.9% of the
 * prompt on a 190-file UI PR, measured 1 Dec): they cost tokens and never hold
 * a defect the reviewer reports. A file left with no hunk is skipped.
 */
export function dropClassNameHunks(files: DiffFile[]): GatedFiles {
  const kept: DiffFile[] = [];
  const skipped: SkippedFile[] = [];
  for (const file of files) {
    const hunks = file.numbered.split(/\n(?=@@ )/);
    const real = hunks.filter((hunk) => !classNameOnly(hunk));
    if (real.length === 0) skipped.push({ path: file.path, reason: 'only className changes' });
    else kept.push(real.length === hunks.length ? file : { ...file, numbered: real.join('\n') });
  }
  return { files: kept, skipped };
}

function classNameOnly(hunk: string): boolean {
  const removed: string[] = [];
  const added: string[] = [];
  for (const line of hunk.split('\n')) {
    const code = line.slice(line.indexOf('|') + 1).replace(CLASS_ATTRIBUTE, '');
    if (line.startsWith('-|')) removed.push(code);
    else if (/^\+\d+\|/.test(line)) added.push(code);
  }
  return added.length > 0 && added.join('\n') === removed.join('\n');
}

/** Tests, fixtures, assets, data and docs: reviewed last when the call budget runs short. */
export const LOW_PRIORITY =
  /(^|\/)(e2e|tests?|__tests__|fixtures?|public|assets|messages|locales?|docs)\/|\.(test|spec)\.[cm]?[jt]sx?$|\.(json|ya?ml|md|mdx|svg|css|scss|txt)$/;

/**
 * Orders files so the ones that matter most come first, since a call budget
 * cuts off the end: files named after words in the PR title, then other code,
 * then tests, assets and data. Diff order is kept within each group, so
 * related files stay in the same chunk.
 */
export function prioritizeFiles(files: DiffFile[], title = ''): DiffFile[] {
  const words = title
    .replace(/^\w+(\([^)]*\))?!?:/, '') // a "feat(scope):" prefix names no file
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 4);
  const rank = (file: DiffFile) => {
    if (LOW_PRIORITY.test(file.path)) return 2;
    const path = file.path.toLowerCase();
    return words.some((word) => path.includes(word)) ? 0 : 1;
  };
  return files
    .map((file, index) => ({ file, index, rank: rank(file) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ file }) => file);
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
