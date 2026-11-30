/** One entry of GitHub's "list pull request files" response. */
export interface PullFile {
  filename: string;
  status: string;
  previous_filename?: string;
  /** Left out for binary files and for files whose diff is too large. */
  patch?: string;
}

/**
 * Rebuilds a unified diff from a PR's files list, for PRs too large for
 * GitHub's `.diff` format (over 20,000 lines). A file without a patch is
 * marked binary, so the review leaves it out.
 */
export function diffFromFiles(files: PullFile[]): string {
  // The header quotes a path with spaces, as git does.
  const quote = (path: string) => (/\s/.test(path) ? `"${path}"` : path);
  return files
    .map((file) => {
      const oldPath = file.previous_filename ?? file.filename;
      const lines = [`diff --git ${quote(`a/${oldPath}`)} ${quote(`b/${file.filename}`)}`];
      if (file.status === 'added') lines.push('new file mode 100644');
      if (file.status === 'removed') lines.push('deleted file mode 100644');
      if (file.status === 'renamed') {
        lines.push(`rename from ${oldPath}`, `rename to ${file.filename}`);
      }
      if (file.patch === undefined) {
        lines.push(`Binary files a/${oldPath} and b/${file.filename} differ`);
        return lines.join('\n');
      }
      lines.push(
        file.status === 'added' ? '--- /dev/null' : `--- a/${oldPath}`,
        file.status === 'removed' ? '+++ /dev/null' : `+++ b/${file.filename}`,
        file.patch,
      );
      return lines.join('\n');
    })
    .join('\n');
}
