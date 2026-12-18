import type { LineRange } from './types.js';

/** Most lines of a caller snippet; a longer enclosing function is cut around the use. */
export const MAX_SNIPPET_LINES = 60;
/** Lines around a use when no enclosing function is known. */
export const AROUND_LINES = 8;

/**
 * The lines to show for a use of a symbol at `line`: its enclosing function when
 * known (cut to {@link MAX_SNIPPET_LINES} around the use), else a few lines around it.
 */
export function snippetRange(line: number, enclosing?: LineRange): LineRange {
  const range = enclosing ?? { start: line - AROUND_LINES, end: line + AROUND_LINES };
  if (range.end - range.start + 1 <= MAX_SNIPPET_LINES) return range;
  const start = Math.max(range.start, line - MAX_SNIPPET_LINES / 2);
  return { start, end: start + MAX_SNIPPET_LINES - 1 };
}
