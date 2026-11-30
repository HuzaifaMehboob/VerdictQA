import { createHash } from 'node:crypto';

/**
 * Reads a unified diff, as GitHub returns it for a pull request, into files
 * and hunks. Two things matter for a review: which new-side lines a comment
 * may point at (GitHub rejects a whole review if one comment points outside
 * the diff), and a numbered copy of each file's changes, so the model cites
 * real line numbers instead of counting.
 */

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface DiffFile {
  /** Path in the PR's head commit (the old path for a deleted file). */
  path: string;
  oldPath?: string;
  status: FileStatus;
  binary: boolean;
  /** New-side line numbers inside the hunks (added and context lines): where a comment may go. */
  commentable: Set<number>;
  additions: number;
  deletions: number;
  /**
   * The file's changes with new-side line numbers, for the prompt, in a compact
   * form: `+12|added`, ` 13|kept`, `-|removed`.
   */
  numbered: string;
}

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

const unquote = (raw: string) => raw.replace(/^"|"$/g, '').replace(/^[ab]\//, '');

export function parseDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: (DiffFile & { lines: string[] }) | undefined;
  let newLine = 0;

  const close = () => {
    if (!file) return;
    const { lines, ...rest } = file;
    files.push({ ...rest, numbered: lines.join('\n') });
    file = undefined;
  };

  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      close();
      const match = /^diff --git (\S+|"[^"]+") (\S+|"[^"]+")$/.exec(line);
      const path = match ? unquote(match[2]!) : line.slice('diff --git '.length);
      file = {
        path,
        status: 'modified',
        binary: false,
        commentable: new Set(),
        additions: 0,
        deletions: 0,
        numbered: '',
        lines: [],
      };
      continue;
    }
    if (!file) continue;

    if (line.startsWith('new file mode')) file.status = 'added';
    else if (line.startsWith('deleted file mode')) file.status = 'deleted';
    else if (line.startsWith('rename from ')) {
      file.status = 'renamed';
      file.oldPath = line.slice('rename from '.length);
    } else if (line.startsWith('rename to ')) file.path = line.slice('rename to '.length);
    else if (line.startsWith('Binary files ') || line === 'GIT binary patch') file.binary = true;
    else if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      // The deleted file's path is on the --- line; the +++ line says /dev/null.
      if (line.startsWith('--- ') && file.status === 'deleted') file.path = unquote(line.slice(4));
    } else if (HUNK.test(line)) {
      newLine = Number(HUNK.exec(line)![1]);
      file.lines.push(line);
    } else if (line.startsWith('+')) {
      file.commentable.add(newLine);
      file.additions++;
      file.lines.push(`+${newLine}|${line.slice(1)}`);
      newLine++;
    } else if (line.startsWith('-')) {
      file.deletions++;
      file.lines.push(`-|${line.slice(1)}`);
    } else if (line.startsWith(' ')) {
      file.commentable.add(newLine);
      file.lines.push(` ${newLine}|${line.slice(1)}`);
      newLine++;
    }
    // "\ No newline at end of file" and anything else carries no line.
  }
  close();
  return files;
}

/**
 * A short hash of a file's changes in the PR. Equal hashes on a later review
 * mean the file's diff did not change, so it needs no new model call.
 */
export function diffHash(file: DiffFile, salt = ''): string {
  // The salt stands for what the review was judged by (rules, strictness):
  // when that changes, every file counts as changed. Empty keeps old hashes valid.
  const input = `${file.path}\n${file.numbered}${salt ? `\n${salt}` : ''}`;
  return createHash('sha256').update(input).digest('hex').slice(0, 16);
}
