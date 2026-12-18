import type { ChangedSymbol, CodeSnippet, SymbolRecord } from '@qa/context';
import type { GraphStore } from '../core/store.js';
import type { IndexSource } from './index-source.js';

export interface IndexQueriesOptions {
  store: GraphStore;
  repoId: number;
  source: IndexSource;
  /** Paths the PR changes: their symbols are read from the head files, not the index. */
  changedPaths: ReadonlySet<string>;
}

/** Most lines of a definition returned in one answer. */
const MAX_DEFINITION_LINES = 80;

/**
 * The questions the reviewer can ask the code graph while it reviews
 * (served over MCP): where a symbol is defined, who uses it, which tests
 * cover it, what a file holds, and what a file looked like at the base.
 * Every answer is about the PR's head, except `base`.
 */
export class IndexQueries {
  constructor(private readonly options: IndexQueriesOptions) {}

  /** Symbols named `name` (optionally in `path`): changed files from their head version. */
  async symbols(name: string, path?: string): Promise<SymbolRecord[]> {
    const { store, repoId, source, changedPaths } = this.options;
    const indexed = (await store.findSymbols(repoId, { name, ...(path && { path }) })).filter(
      (symbol) => !changedPaths.has(symbol.path),
    );
    const heads = await Promise.all(
      [...changedPaths]
        .filter((changed) => !path || changed === path)
        .map(async (changed) => (await source.outline('head', changed))?.symbols ?? []),
    );
    const fromHead = heads.flat().filter((symbol) => symbol.name === name);
    return [...fromHead, ...indexed].sort(
      (a, b) => a.path.localeCompare(b.path) || a.span.startLine - b.span.startLine,
    );
  }

  async definition(name: string, path?: string, limit = 3): Promise<CodeSnippet[]> {
    const out: CodeSnippet[] = [];
    for (const symbol of (await this.symbols(name, path)).slice(0, limit)) {
      const start = symbol.span.startLine;
      const end = Math.min(symbol.span.endLine, start + MAX_DEFINITION_LINES - 1);
      const snippet = await this.options.source.snippet('head', symbol.path, { start, end });
      if (snippet) out.push(snippet);
    }
    return out;
  }

  async references(name: string, path?: string, limit = 10): Promise<CodeSnippet[]> {
    const symbol = (await this.symbols(name, path))[0];
    return symbol ? this.options.source.references(asChanged(symbol), limit) : [];
  }

  async tests(name: string, path?: string, limit = 5): Promise<CodeSnippet[]> {
    const symbol = (await this.symbols(name, path))[0];
    return symbol ? this.options.source.tests(asChanged(symbol), limit) : [];
  }

  /** `kind name (lines a-b): signature`, one line per symbol of the file at head. */
  async outline(path: string): Promise<string[]> {
    const outline = await this.options.source.outline('head', path);
    return (outline?.symbols ?? []).map(
      (symbol) =>
        `${symbol.kind} ${symbol.qualifiedName} (lines ${symbol.span.startLine}-${symbol.span.endLine})${
          symbol.signature ? `: ${symbol.signature.replace(/\s+/g, ' ').trim()}` : ''
        }`,
    );
  }

  base(path: string, start: number, end: number): Promise<CodeSnippet | null> {
    return this.options.source.snippet('base', path, { start, end: Math.min(end, start + 199) });
  }
}

/** A symbol as the context source's questions expect it (nothing changed about it). */
function asChanged(symbol: SymbolRecord): ChangedSymbol {
  return {
    key: `${symbol.path}#${symbol.kind}:${symbol.qualifiedName}`,
    path: symbol.path,
    name: symbol.name,
    qualifiedName: symbol.qualifiedName,
    kind: symbol.kind,
    changes: [],
    base: symbol,
    head: symbol,
  };
}
