import type { ChangedSymbol, CodeSnippet, FileOutline, LineRange, Rev } from './types.js';

/** Reads a file of the PR at base or head; null when it does not exist there. */
export interface RepoReader {
  readFile(rev: Rev, path: string): Promise<string | null>;
}

export interface SearchHit {
  path: string;
  line: number;
}

/** Whole-word, fixed-string search over the head checkout. */
export interface CodeSearch {
  findWord(word: string, options: { limit: number; exclude?: string[] }): Promise<SearchHit[]>;
}

/**
 * Where the context pack gets code from. Phase 1 reads files and searches them
 * ({@link FallbackSource}); Phase 2 answers the same questions from the index.
 */
export interface ContextSource {
  outline(rev: Rev, path: string): Promise<FileOutline | null>;
  /** Code that uses the symbol, best first. */
  references(symbol: ChangedSymbol, limit: number): Promise<CodeSnippet[]>;
  /** Test files that use the symbol: one line each, best first. */
  tests(symbol: ChangedSymbol, limit: number): Promise<CodeSnippet[]>;
  /** Lines of a file, cut to the file's length; null when the file is missing. */
  snippet(rev: Rev, path: string, range: LineRange): Promise<CodeSnippet | null>;
  /** Files a file imports or is imported by (from an index); lets unrelated-looking changes share a call. */
  neighbors?(path: string): Promise<string[]>;
  /** A short map of the code around the changed files, within a token budget; empty when unknown. */
  repoMap?(focus: string[], maxTokens: number): Promise<string>;
}
