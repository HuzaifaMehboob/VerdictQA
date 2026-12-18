import type { IndexBatch, IndexerId } from './types.js';

export interface IndexInput {
  repoRoot: string;
  paths: string[]; // files to (re)index; all for a full run
  readFile(path: string): Promise<string>;
}

export interface Indexer {
  readonly id: IndexerId;
  readonly version: string;
  supports(language: string): boolean;
  index(input: IndexInput): Promise<IndexBatch>;
  dispose?(): Promise<void>;
}

export interface LanguageAdapter {
  language: string;
  extensions: string[]; // ['.ts', '.tsx']
  // tree-sitter specifics stay inside the tree-sitter indexer's adapters
}
