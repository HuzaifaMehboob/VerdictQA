import type { SymbolRecord } from '../core/types.js';
import type { ChangedFile, ChangedSymbol, ChangeKind, FileOutline, LineRange } from './types.js';

const keyOf = (symbol: SymbolRecord) => `${symbol.kind}:${symbol.qualifiedName}`;
const overlaps = (a: LineRange, b: LineRange) => a.start <= b.end && b.start <= a.end;
const squash = (signature?: string) => (signature ?? '').replace(/\s+/g, ' ').trim();

/**
 * The symbols of one file that the PR added, removed or changed, and how. Symbols
 * are matched by kind and qualified name, so a moved function is not a new one.
 * Sorted by head line (removed symbols last, by base line).
 */
export function changedSymbols(
  file: ChangedFile,
  base: FileOutline | null,
  head: FileOutline | null,
): ChangedSymbol[] {
  const before = new Map((base?.symbols ?? []).map((s) => [keyOf(s), s]));
  const after = new Map((head?.symbols ?? []).map((s) => [keyOf(s), s]));
  const out: ChangedSymbol[] = [];

  for (const [key, now] of after) {
    const was = before.get(key);
    const changes: ChangeKind[] = [];
    if (!was) changes.push('added');
    else {
      // A variable's "signature" holds its value: a new value is a body change, not a new contract.
      if (now.kind !== 'variable' && squash(was.signature) !== squash(now.signature)) {
        changes.push('signature');
      }
      if (was.exported !== now.exported) changes.push('export');
      const span = { start: now.span.startLine, end: now.span.endLine };
      if (changes.length === 0 && file.touched.some((range) => overlaps(range, span))) {
        changes.push('body');
      }
    }
    if (changes.length) out.push(entry(file.path, now, changes, was, now));
  }
  for (const [key, was] of before) {
    if (!after.has(key)) out.push(entry(file.path, was, ['removed'], was, undefined));
  }
  const line = (s: ChangedSymbol) => s.head?.span.startLine ?? Number.MAX_SAFE_INTEGER;
  return out.sort(
    (a, b) => line(a) - line(b) || (a.base?.span.startLine ?? 0) - (b.base?.span.startLine ?? 0),
  );
}

function entry(
  path: string,
  symbol: SymbolRecord,
  changes: ChangeKind[],
  base?: SymbolRecord,
  head?: SymbolRecord,
): ChangedSymbol {
  return {
    key: `${path}#${keyOf(symbol)}`,
    path,
    name: symbol.name,
    qualifiedName: symbol.qualifiedName,
    kind: symbol.kind,
    changes,
    ...(base && { base }),
    ...(head && { head }),
  };
}

/** Changes that can break other code: callers are worth showing for these. */
export const breaksCallers = (symbol: ChangedSymbol) =>
  symbol.changes.some((c) => c === 'signature' || c === 'removed' || c === 'export');
