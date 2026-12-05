import { readFile } from 'node:fs/promises';
import { Language, Parser, Query } from 'web-tree-sitter';

export interface PooledParser {
  parser: Parser;
  language: Language;
  query: Query;
}

// Process-wide: the WASM runtime is initialised once, each grammar and its query loaded once.
// Keyed by grammar: every caller passes the same query files for a given grammar.
let runtime: Promise<void> | undefined;
const pool = new Map<string, Promise<PooledParser>>();

export function getParser(wasmPath: string, queryPaths: string[]): Promise<PooledParser> {
  let entry = pool.get(wasmPath);
  if (!entry) {
    entry = load(wasmPath, queryPaths);
    pool.set(wasmPath, entry);
  }
  return entry;
}

async function load(wasmPath: string, queryPaths: string[]): Promise<PooledParser> {
  runtime ??= Parser.init();
  await runtime;
  const language = await Language.load(wasmPath);
  const parser = new Parser();
  parser.setLanguage(language);
  const sources = await Promise.all(queryPaths.map((p) => readFile(p, 'utf8')));
  const query = new Query(language, sources.join('\n'));
  return { parser, language, query };
}
