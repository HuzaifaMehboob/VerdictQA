import type { SymbolRecord } from '../../src/core/types.js';
import type { CodeSearch, RepoReader } from '../../src/pack/ports.js';
import type { Rev } from '../../src/pack/types.js';

export function symbol(
  over: Partial<SymbolRecord> & { name: string; start: number; end: number },
): SymbolRecord {
  const { start, end, ...rest } = over;
  const kind = rest.kind ?? 'function';
  const path = rest.path ?? 'src/a.ts';
  return {
    id: `${path}#${kind}:${rest.qualifiedName ?? rest.name}`,
    path,
    qualifiedName: rest.name,
    kind,
    exported: true,
    signature: `export function ${rest.name}()`,
    span: { startLine: start, startCol: 0, endLine: end, endCol: 1 },
    indexer: 'tree-sitter',
    indexerVersion: 'test',
    confidence: 'exact',
    ...rest,
  };
}

/** A repo held in memory: one map of files per side of the PR. */
export function memoryRepo(base: Record<string, string>, head: Record<string, string>) {
  const reader: RepoReader = {
    readFile: async (rev: Rev, path: string) => (rev === 'base' ? base : head)[path] ?? null,
  };
  const search: CodeSearch = {
    findWord: async (word, { limit, exclude = [] }) => {
      const pattern = new RegExp(`\\b${word}\\b`);
      const hits = Object.entries(head)
        .filter(([path]) => !exclude.includes(path))
        .sort(([a], [b]) => a.localeCompare(b))
        .flatMap(([path, text]) =>
          text
            .split('\n')
            .flatMap((line, i) => (pattern.test(line) ? [{ path, line: i + 1 }] : [])),
        );
      return hits.slice(0, limit);
    },
  };
  return { reader, search };
}
