import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TreeSitterLanguageAdapter } from '../../language-adapter.js';

const here = dirname(fileURLToPath(import.meta.url));

export const javascriptAdapter: TreeSitterLanguageAdapter = {
  language: 'javascript',
  extensions: ['.js', '.jsx', '.mjs', '.cjs'],
  grammarFor: () => join(here, 'tree-sitter-javascript.wasm'),
  queryPathsFor: () => [join(here, 'tags.scm'), join(here, '..', 'jsx.scm')],
};
