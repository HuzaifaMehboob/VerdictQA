/**
 * Minimal glob matching for the "ignore paths" setting, like .gitignore:
 * `*` matches within one folder, `**` across folders, `?` one character.
 * A pattern without a slash matches the file name in any folder (`*.sql`),
 * and a pattern ending in `/` matches everything under that folder (`docs/`).
 */
export function globToRegExp(pattern: string): RegExp {
  let glob = pattern.trim().replace(/^\.?\//, '');
  if (glob.endsWith('/')) glob += '**';
  const anywhere = !glob.includes('/');

  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]!;
    if (char === '*' && glob[i + 1] === '*') {
      // `**/` = any folders (or none); a trailing `**` = anything below.
      if (glob[i + 2] === '/') {
        source += '(?:.*/)?';
        i += 2;
      } else {
        source += '.*';
        i += 1;
      }
    } else if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`${anywhere ? '(?:^|/)' : '^'}${source}$`);
}

/** Whether `path` matches any of the patterns. */
export function matchesAny(path: string, patterns: string[]): boolean {
  return patterns.some((pattern) => globToRegExp(pattern).test(path));
}
