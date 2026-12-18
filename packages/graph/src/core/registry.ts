import { TreeSitterIndexer, type Indexer, type IndexerId } from '@qa/context';

const FACTORIES = new Map<IndexerId, () => Indexer>([
  ['tree-sitter', () => new TreeSitterIndexer()],
]);

export const registeredIndexers: IndexerId[] = [...FACTORIES.keys()];

export function createIndexer(id: IndexerId): Indexer {
  const factory = FACTORIES.get(id);
  if (!factory) throw new Error(`unknown indexer: ${id}`);
  return factory();
}
