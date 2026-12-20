import type { ImportEdge, SymbolKind, SymbolRecord } from '../core/types.js';

/** Which side of the PR a file is read from. */
export type Rev = 'base' | 'head';

/** 1-based, inclusive. */
export interface LineRange {
  start: number;
  end: number;
}

/** A file the PR changes, as the review hands it over (no diff text: the review keeps that). */
export interface ChangedFile {
  /** Path at head (the old path for a deleted file). */
  path: string;
  /** Path at base, when the file was renamed. */
  oldPath?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  /** Head-side lines the PR added or removed next to, merged into ranges. */
  touched: LineRange[];
  /** Characters of this file's numbered diff: what it costs in the prompt. */
  size: number;
}

/** One file's symbols and imports, as the tree-sitter indexer reads them. */
export interface FileOutline {
  path: string;
  symbols: SymbolRecord[];
  imports: ImportEdge[];
}

export type ChangeKind = 'signature' | 'body' | 'added' | 'removed' | 'export';

export interface ChangedSymbol {
  /** `<head path>#<kind>:<qualified name>`. */
  key: string;
  path: string;
  name: string;
  qualifiedName: string;
  kind: SymbolKind;
  changes: ChangeKind[];
  base?: SymbolRecord;
  head?: SymbolRecord;
}

/** Lines of a file at head, with where they are, for the prompt and for evidence. */
export interface CodeSnippet {
  path: string;
  range: LineRange;
  text: string;
}
