import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TreeSitterLanguageAdapter } from '../../language-adapter.js';

const here = dirname(fileURLToPath(import.meta.url));

export const typescriptAdapter: TreeSitterLanguageAdapter = {
  language: 'typescript',
  extensions: ['.ts', '.mts', '.cts', '.tsx'],
  grammarFor: (extension) =>
    join(here, extension === '.tsx' ? 'tree-sitter-tsx.wasm' : 'tree-sitter-typescript.wasm'),
  queryPathsFor: (extension) =>
    extension === '.tsx'
      ? [join(here, 'tags.scm'), join(here, '..', 'jsx.scm')]
      : [join(here, 'tags.scm')],
};
