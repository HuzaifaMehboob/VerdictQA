import { createIndexer, registeredIndexers } from '../../src/core/registry.js';
import { describeIndexerContract } from './indexer-contract.js';

for (const id of registeredIndexers) {
  describeIndexerContract(() => createIndexer(id));
}
