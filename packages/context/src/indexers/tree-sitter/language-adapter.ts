import type { LanguageAdapter } from '../../core/indexer.js';

export interface TreeSitterLanguageAdapter extends LanguageAdapter {
  /** Absolute path of the grammar `.wasm` for a file extension such as `.tsx`. */
  grammarFor(extension: string): string;
  /** Absolute paths of the query files, concatenated and run against every file of the extension. */
  queryPathsFor(extension: string): string[];
}
