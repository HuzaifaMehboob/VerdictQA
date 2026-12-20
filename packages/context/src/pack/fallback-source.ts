import { posix } from 'node:path';
import type { Indexer } from '../core/indexer.js';
import type { SymbolRecord } from '../core/types.js';
import type { CodeSearch, ContextSource, RepoReader } from './ports.js';
import { isTestPath } from './test-paths.js';
import type { ChangedSymbol, CodeSnippet, FileOutline, LineRange, Rev } from './types.js';

/** Names too common to search for: they would match code that has nothing to do with the change. */
const GENERIC = new Set([
  'get',
  'set',
  'init',
  'run',
  'main',
  'handle',
  'handler',
  'render',
  'default',
  'index',
  'create',
  'update',
  'delete',
  'remove',
  'load',
  'save',
  'value',
  'data',
  'props',
  'config',
]);
/** Most lines of a caller snippet; a longer enclosing function is cut around the call. */
const MAX_SNIPPET = 60;
/** Lines around a call when no enclosing function is known. */
const AROUND = 8;

export interface FallbackSourceOptions {
  reader: RepoReader;
  search: CodeSearch;
  /** Reads symbols and imports; the tree-sitter indexer. */
  indexer: Indexer;
}

/**
 * Phase 1's context source: parses files with the indexer on demand and finds
 * callers by searching for the symbol's name. Results are cached for the review.
 */
export class FallbackSource implements ContextSource {
  private readonly outlines = new Map<string, Promise<FileOutline | null>>();
  private readonly hits = new Map<string, Promise<{ path: string; line: number }[]>>();

  constructor(private readonly options: FallbackSourceOptions) {}

  outline(rev: Rev, path: string): Promise<FileOutline | null> {
    const key = `${rev}:${path}`;
    let outline = this.outlines.get(key);
    if (!outline) {
      outline = this.parse(rev, path);
      this.outlines.set(key, outline);
    }
    return outline;
  }

  async references(symbol: ChangedSymbol, limit: number): Promise<CodeSnippet[]> {
    const hits = (await this.search(symbol)).filter((hit) => !isTestPath(hit.path));
    const ranked = await this.rank(hits, symbol.path);
    const snippets: CodeSnippet[] = [];
    const seen = new Set<string>();
    for (const hit of ranked) {
      if (snippets.length >= limit) break;
      if (await this.isImport(hit.path, hit.line)) continue;
      const snippet = await this.around(hit.path, hit.line);
      const key = `${snippet?.path}:${snippet?.range.start}`;
      if (snippet && !seen.has(key)) {
        seen.add(key);
        snippets.push(snippet);
      }
    }
    return snippets;
  }

  async tests(symbol: ChangedSymbol, limit: number): Promise<CodeSnippet[]> {
    const hits = (await this.search(symbol)).filter((hit) => isTestPath(hit.path));
    const out: CodeSnippet[] = [];
    for (const hit of hits.slice(0, limit)) {
      const line = await this.snippet('head', hit.path, { start: hit.line, end: hit.line });
      if (line) out.push(line);
    }
    return out;
  }

  async snippet(rev: Rev, path: string, range: LineRange): Promise<CodeSnippet | null> {
    const text = await this.options.reader.readFile(rev, path);
    if (text === null) return null;
    const lines = text.split('\n');
    const start = Math.max(1, range.start);
    const end = Math.min(lines.length, range.end);
    if (end < start) return null;
    return { path, range: { start, end }, text: lines.slice(start - 1, end).join('\n') };
  }

  private async parse(rev: Rev, path: string): Promise<FileOutline | null> {
    const { reader, indexer } = this.options;
    if ((await reader.readFile(rev, path)) === null) return null;
    try {
      const batch = await indexer.index({
        repoRoot: '',
        paths: [path],
        readFile: async (file) => {
          const text = await reader.readFile(rev, file);
          if (text === null) throw new Error(`${file} does not exist at ${rev}`);
          return text;
        },
      });
      return {
        path,
        symbols: batch.symbols.filter((s) => s.path === path),
        imports: batch.imports.filter((i) => i.fromPath === path),
      };
    } catch {
      return null; // an unsupported or unparsable file: no outline, the diff still goes in
    }
  }

  /** Whole-word hits for the symbol's name outside its own file; none for generic names. */
  private search(symbol: ChangedSymbol): Promise<{ path: string; line: number }[]> {
    if (symbol.name.length < 4 || GENERIC.has(symbol.name.toLowerCase()))
      return Promise.resolve([]);
    let found = this.hits.get(symbol.key);
    if (!found) {
      found = this.options.search
        .findWord(symbol.name, { limit: 50, exclude: [symbol.path] })
        .catch(() => []);
      this.hits.set(symbol.key, found);
    }
    return found;
  }

  /** An import or re-export line names the symbol but says nothing about how it is used. */
  private async isImport(path: string, line: number): Promise<boolean> {
    const text = (await this.snippet('head', path, { start: line, end: line }))?.text ?? '';
    return /^\s*(import\b|export\s.*\bfrom\b)/.test(text);
  }

  /** Files that import the symbol's file first, then the same folder, then the rest; stable within each. */
  private async rank(hits: { path: string; line: number }[], target: string) {
    const scored = await Promise.all(
      hits.map(async (hit, order) => {
        const outline = await this.outline('head', hit.path);
        const imports = outline?.imports.some((edge) => edge.toPath === target) ?? false;
        const sameDir = posix.dirname(hit.path) === posix.dirname(target);
        return { hit, order, score: imports ? 0 : sameDir ? 1 : 2 };
      }),
    );
    return scored.sort((a, b) => a.score - b.score || a.order - b.order).map((s) => s.hit);
  }

  /** The function around a line, cut to {@link MAX_SNIPPET} lines; ±{@link AROUND} lines without one. */
  private async around(path: string, line: number): Promise<CodeSnippet | null> {
    const outline = await this.outline('head', path);
    const enclosing = innermost(outline?.symbols ?? [], line);
    let range = enclosing
      ? { start: enclosing.span.startLine, end: enclosing.span.endLine }
      : { start: line - AROUND, end: line + AROUND };
    if (range.end - range.start + 1 > MAX_SNIPPET) {
      const start = Math.max(range.start, line - MAX_SNIPPET / 2);
      range = { start, end: start + MAX_SNIPPET - 1 };
    }
    return this.snippet('head', path, range);
  }
}

/** The smallest function, method or component that contains the line. */
function innermost(symbols: SymbolRecord[], line: number): SymbolRecord | undefined {
  return symbols
    .filter(
      (s) =>
        (s.kind === 'function' || s.kind === 'method' || s.kind === 'component') &&
        s.span.startLine <= line &&
        s.span.endLine >= line,
    )
    .sort((a, b) => a.span.endLine - a.span.startLine - (b.span.endLine - b.span.startLine))[0];
}
