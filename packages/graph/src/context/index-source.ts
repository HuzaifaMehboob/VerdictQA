import {
  isTestPath,
  snippetRange,
  type ChangedSymbol,
  type CodeSnippet,
  type ContextSource,
  type FileOutline,
  type LineRange,
  type ReferenceRecord,
  type RepoReader,
  type Rev,
} from '@qa/context';
import type { GraphStore } from '../core/store.js';

export interface IndexSourceOptions {
  store: GraphStore;
  repoId: number;
  /** Reads head (and base) files for snippet text. */
  reader: RepoReader;
  /** Answers for the PR's own changed files, whose head versions are not in the index. */
  head: ContextSource;
  /** Paths the PR changes: the index holds their base version, so their uses come from `head`. */
  changedPaths: ReadonlySet<string>;
}

/** Exported symbols listed per file in the repo map. */
const MAP_SYMBOLS = 6;

/**
 * Phase 2's context source: the index of the PR's base commit answers who uses
 * a symbol (by name, confirmed by imports), with the enclosing function for each
 * use. The PR's changed files are answered by `head`, since the index only knows
 * their old versions. When the index knows nothing, `head` answers.
 */
export class IndexSource implements ContextSource {
  constructor(private readonly options: IndexSourceOptions) {}

  async outline(rev: Rev, path: string): Promise<FileOutline | null> {
    if (rev === 'head') return this.options.head.outline(rev, path);
    const { store, repoId } = this.options;
    const symbols = await store.findSymbols(repoId, { path });
    return symbols.length ? { path, symbols, imports: [] } : this.options.head.outline(rev, path);
  }

  async references(symbol: ChangedSymbol, limit: number): Promise<CodeSnippet[]> {
    const uses = (await this.uses(symbol)).filter((use) => !isTestPath(use.path));
    const fromIndex = await this.snippets(uses, limit);
    if (fromIndex.length >= limit) return fromIndex;
    // Uses inside other changed files, from their head versions.
    const inChanged = (await this.options.head.references(symbol, limit)).filter((s) =>
      this.options.changedPaths.has(s.path),
    );
    const merged = [...fromIndex, ...inChanged].slice(0, limit);
    return merged.length ? merged : this.options.head.references(symbol, limit);
  }

  async tests(symbol: ChangedSymbol, limit: number): Promise<CodeSnippet[]> {
    const uses = (await this.uses(symbol)).filter((use) => isTestPath(use.path));
    const out: CodeSnippet[] = [];
    const seen = new Set<string>();
    for (const use of uses) {
      if (out.length >= limit) break;
      if (seen.has(use.path)) continue; // one line per test file
      seen.add(use.path);
      const line = use.span.startLine;
      const snippet = await this.snippet('head', use.path, { start: line, end: line });
      if (snippet) out.push(snippet);
    }
    return out.length ? out : this.options.head.tests(symbol, limit);
  }

  snippet(rev: Rev, path: string, range: LineRange): Promise<CodeSnippet | null> {
    return this.options.head.snippet(rev, path, range);
  }

  async neighbors(path: string): Promise<string[]> {
    const { store, repoId } = this.options;
    const [imports, importers] = await Promise.all([
      store.findImports(repoId, path),
      store.findImporters(repoId, path),
    ]);
    const paths = [
      ...imports.flatMap((edge) => (edge.toPath ? [edge.toPath] : [])),
      ...importers.map((edge) => edge.fromPath),
    ];
    return [...new Set(paths)].filter((other) => other !== path).sort();
  }

  /**
   * The changed files and the files most connected to them, each with its
   * exported signatures, most connected first, within `maxTokens`.
   */
  async repoMap(focus: string[], maxTokens: number): Promise<string> {
    const score = new Map<string, number>(focus.map((path) => [path, Number.MAX_SAFE_INTEGER]));
    for (const path of focus) {
      for (const neighbor of await this.neighbors(path)) {
        if (!focus.includes(neighbor)) score.set(neighbor, (score.get(neighbor) ?? 0) + 1);
      }
    }
    const ranked = [...score.entries()]
      .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
      .map(([path]) => path);
    const lines: string[] = [];
    let used = 0;
    for (const path of ranked) {
      const line = await this.mapLine(path);
      if (!line) continue;
      const cost = Math.ceil((line.length + 1) / 3.5);
      if (used + cost > maxTokens) break;
      lines.push(line);
      used += cost;
    }
    return lines.join('\n');
  }

  /** `path: signature; signature` for a file's exported symbols (at most six). */
  private async mapLine(path: string): Promise<string> {
    const { store, repoId } = this.options;
    const exported = (await store.findSymbols(repoId, { path }))
      .filter((symbol) => symbol.exported && symbol.kind !== 'method')
      .sort((a, b) => a.span.startLine - b.span.startLine)
      .slice(0, MAP_SYMBOLS);
    if (exported.length === 0) return '';
    const signatures = exported.map((symbol) =>
      (symbol.signature ?? symbol.name).replace(/\s+/g, ' ').trim().slice(0, 100),
    );
    return `${path}: ${signatures.join('; ')}`;
  }

  /**
   * References spelled like the symbol in unchanged files that import its file
   * (or in its own file), from the index of the base commit.
   */
  private async uses(symbol: ChangedSymbol): Promise<ReferenceRecord[]> {
    const { store, repoId, changedPaths } = this.options;
    const target = symbol.base?.path ?? symbol.path;
    const importers = new Set(
      (await store.findImporters(repoId, target))
        .filter((edge) => edge.names.includes(symbol.name) || edge.names.includes('*'))
        .map((edge) => edge.fromPath),
    );
    return (await store.findReferencesByName(repoId, symbol.name)).filter(
      (ref) => !changedPaths.has(ref.path) && (importers.has(ref.path) || ref.path === target),
    );
  }

  /** One snippet per enclosing function, best first, up to `limit`. */
  private async snippets(uses: ReferenceRecord[], limit: number): Promise<CodeSnippet[]> {
    const { store, repoId } = this.options;
    const out: CodeSnippet[] = [];
    const seen = new Set<string>();
    for (const use of uses) {
      if (out.length >= limit) break;
      const key = use.enclosingSymbolId ?? `${use.path}:${use.span.startLine}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const enclosing = use.enclosingSymbolId
        ? (await store.findSymbols(repoId, { id: use.enclosingSymbolId }))[0]
        : undefined;
      const span = enclosing && { start: enclosing.span.startLine, end: enclosing.span.endLine };
      const snippet = await this.snippet('head', use.path, snippetRange(use.span.startLine, span));
      if (snippet) out.push(snippet);
    }
    return out;
  }
}
