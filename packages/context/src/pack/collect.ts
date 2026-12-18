import { breaksCallers } from './changed-symbols.js';
import { itemId, type ContextItem } from './items.js';
import type { ContextSource } from './ports.js';
import type { ChangedSymbol, CodeSnippet, FileOutline } from './types.js';

export interface CollectLimits {
  /** Callers shown per changed symbol. */
  callersPerSymbol: number;
  /** Tests listed per changed symbol. */
  testsPerSymbol: number;
}

/** Lines kept in an item's short form. */
const SHORT_LINES = 6;

/**
 * Every item worth packing for these changed symbols: their old and new
 * signatures, their callers, the types their new signatures name, and their tests.
 * The packer decides what fits.
 */
export async function collectItems(
  symbols: ChangedSymbol[],
  headOutlines: FileOutline[],
  source: ContextSource,
  limits: CollectLimits,
): Promise<ContextItem[]> {
  const items: ContextItem[] = [];
  for (const symbol of symbols) {
    if (symbol.changes.includes('added')) continue; // nothing calls it yet
    const breaking = breaksCallers(symbol);
    if (breaking) items.push(signatureItem(symbol));
    const callers = await source.references(symbol, limits.callersPerSymbol);
    for (const snippet of callers) {
      items.push(snippetItem(breaking ? 'caller' : 'body-caller', snippet, symbol.key));
    }
    if (breaking && symbol.head) items.push(...(await typeItems(symbol, headOutlines, source)));
    for (const test of await source.tests(symbol, limits.testsPerSymbol)) {
      items.push({
        id: itemId('test', test.path, test.range),
        kind: 'test',
        path: test.path,
        range: test.range,
        text: `${test.path}:${test.range.start} ${test.text.trim().slice(0, 160)} (tests ${symbol.key})`,
        about: symbol.key,
      });
    }
  }
  return items;
}

function signatureItem(symbol: ChangedSymbol): ContextItem {
  const line = symbol.head?.span.startLine ?? symbol.base!.span.startLine;
  const lines = [
    `${symbol.key}: ${symbol.changes.join(', ')}`,
    symbol.base && `  base: ${symbol.base.signature ?? symbol.base.name}`,
    symbol.head ? `  head: ${symbol.head.signature ?? symbol.head.name}` : '  head: (removed)',
  ].filter(Boolean);
  return {
    id: itemId('changed-def', symbol.path, { start: line, end: line }),
    kind: 'changed-def',
    path: symbol.path,
    range: { start: line, end: line },
    text: lines.join('\n'),
    about: symbol.key,
  };
}

function snippetItem(
  kind: 'caller' | 'body-caller',
  snippet: CodeSnippet,
  about: string,
): ContextItem {
  const lines = snippet.text.split('\n');
  return {
    id: itemId(kind, snippet.path, snippet.range),
    kind,
    path: snippet.path,
    range: snippet.range,
    text: snippet.text,
    ...(lines.length > SHORT_LINES && { short: [...lines.slice(0, SHORT_LINES), '…'].join('\n') }),
    about,
  };
}

/** Types and interfaces from the changed files that the new signature names. */
async function typeItems(
  symbol: ChangedSymbol,
  headOutlines: FileOutline[],
  source: ContextSource,
): Promise<ContextItem[]> {
  const signature = symbol.head?.signature ?? '';
  const named = new Set(signature.match(/\b[A-Z][A-Za-z0-9_]*\b/g) ?? []);
  const types = headOutlines
    .flatMap((outline) => outline.symbols)
    .filter((s) => (s.kind === 'type' || s.kind === 'interface') && named.has(s.name));
  const items: ContextItem[] = [];
  for (const type of types) {
    const range = {
      start: type.span.startLine,
      end: Math.min(type.span.endLine, type.span.startLine + 40),
    };
    const snippet = await source.snippet('head', type.path, range);
    if (snippet)
      items.push({
        ...snippetItem('caller', snippet, symbol.key),
        kind: 'type',
        id: itemId('type', type.path, range),
      });
  }
  return items;
}
