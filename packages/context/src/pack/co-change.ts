/** A file that usually changes with one the PR changes, but is not in the PR. */
export interface CoChangeHint {
  /** The changed file. */
  path: string;
  /** The file that usually changes with it. */
  partner: string;
  /** Commits that changed both. */
  together: number;
  /** Commits that changed `path`. */
  total: number;
}

export interface CoChangeOptions {
  /** Least commits that changed both (default 3). */
  minTogether?: number;
  /** Least share of `path`'s commits that also changed the partner (default 0.6). */
  minShare?: number;
  /** Commits touching more files than this are bulk changes (formatting, renames) and are ignored (default 30). */
  maxFilesPerCommit?: number;
  /** Most hints in all (default 8). */
  limit?: number;
}

/**
 * From recent commits (each a list of the files it changed), the files that
 * usually change with the PR's files but are missing from the PR: a common
 * sign of a forgotten update (a test, a type, a migration, a doc).
 */
export function coChangeHints(
  commits: string[][],
  changed: string[],
  { minTogether = 3, minShare = 0.6, maxFilesPerCommit = 30, limit = 8 }: CoChangeOptions = {},
): CoChangeHint[] {
  const inPr = new Set(changed);
  const totals = new Map<string, number>();
  const pairs = new Map<string, Map<string, number>>();
  for (const files of commits) {
    const unique = [...new Set(files)];
    if (unique.length < 2 || unique.length > maxFilesPerCommit) continue;
    for (const path of unique) {
      if (!inPr.has(path)) continue;
      totals.set(path, (totals.get(path) ?? 0) + 1);
      const partners = pairs.get(path) ?? new Map<string, number>();
      for (const other of unique) {
        if (other !== path && !inPr.has(other)) partners.set(other, (partners.get(other) ?? 0) + 1);
      }
      pairs.set(path, partners);
    }
  }
  const hints: CoChangeHint[] = [];
  for (const [path, partners] of pairs) {
    const total = totals.get(path)!;
    for (const [partner, together] of partners) {
      if (together >= minTogether && together / total >= minShare) {
        hints.push({ path, partner, together, total });
      }
    }
  }
  return hints
    .sort(
      (a, b) =>
        b.together / b.total - a.together / a.total ||
        b.together - a.together ||
        a.path.localeCompare(b.path) ||
        a.partner.localeCompare(b.partner),
    )
    .slice(0, limit);
}

/** One line per hint, for the prompt; empty without hints. */
export function renderCoChange(hints: CoChangeHint[]): string {
  return hints
    .map(
      (hint) =>
        `- ${hint.partner} changed with ${hint.path} in ${hint.together} of its last ${hint.total} commits, but is not in this PR`,
    )
    .join('\n');
}
