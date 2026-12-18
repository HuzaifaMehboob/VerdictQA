import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type { Node, Query, Tree } from 'web-tree-sitter';
import type { Indexer, IndexInput } from '../../core/indexer.js';
import { symbolId } from '../../core/types.js';
import type {
  IndexBatch,
  ReferenceKind,
  ReferenceRecord,
  Span,
  SymbolKind,
  SymbolRecord,
} from '../../core/types.js';
import { createResolver, rawImports } from './imports.js';
import type { RawImport } from './imports.js';
import type { TreeSitterLanguageAdapter } from './language-adapter.js';
import { javascriptAdapter } from './languages/javascript/adapter.js';
import { typescriptAdapter } from './languages/typescript/adapter.js';
import { getParser } from './parser-pool.js';

const ADAPTERS: TreeSitterLanguageAdapter[] = [typescriptAdapter, javascriptAdapter];

/** File extensions the tree-sitter indexer reads. */
export const INDEXED_EXTENSIONS: readonly string[] = ADAPTERS.flatMap((a) => a.extensions);

/** True when the tree-sitter indexer can read this file. */
export const isIndexable = (path: string) => INDEXED_EXTENSIONS.includes(posix.extname(path));
const FUNCTION_VALUES = new Set(['arrow_function', 'function_expression', 'generator_function']);
const ENCLOSING_KINDS = new Set<SymbolKind>(['class', 'function', 'method', 'component']);
const PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/;
const SIGNATURES = new Set(['function_signature', 'method_signature', 'abstract_method_signature']);
const REFERENCE_KINDS: Record<string, ReferenceKind> = {
  'reference.call': 'call',
  'reference.class': 'call', // `new X()`
  'reference.type': 'type',
  'reference.jsx': 'jsx',
};
const NAME_NODES = new Set(['identifier', 'property_identifier', 'type_identifier']);
// Nodes whose `name` field declares a type rather than referring to one.
const TYPE_DECLARATIONS = new Set([
  'interface_declaration',
  'type_alias_declaration',
  'class_declaration',
  'abstract_class_declaration',
  'class',
  'type_parameter',
  'mapped_type_clause',
]);

interface Definition {
  node: Node;
  name: string;
  kind: SymbolKind;
}

interface Use {
  node: Node; // the name node
  kind: ReferenceKind;
}

export class TreeSitterIndexer implements Indexer {
  readonly id = 'tree-sitter';
  readonly version = '0.1.0';

  supports(language: string): boolean {
    return ADAPTERS.some((a) => a.language === language);
  }

  async index(input: IndexInput): Promise<IndexBatch> {
    const batch: IndexBatch = {
      files: [],
      symbols: [],
      references: [],
      imports: [],
      removedPaths: [],
    };
    const resolve = createResolver(input.readFile);
    const seen = new Set<string>();
    for (const inputPath of input.paths) {
      const path = normalizePath(inputPath);
      if (seen.has(path)) continue;
      seen.add(path);
      const extension = posix.extname(path);
      const adapter = ADAPTERS.find((a) => a.extensions.includes(extension));
      if (!adapter) continue;

      const content = await input.readFile(inputPath);
      batch.files.push({
        path,
        language: adapter.language,
        contentHash: createHash('sha256').update(content).digest('hex'),
      });

      const { parser, query } = await getParser(
        adapter.grammarFor(extension),
        adapter.queryPathsFor(extension),
      );
      const tree = parser.parse(content.startsWith('\uFEFF') ? content.slice(1) : content);
      if (!tree) throw new Error(`tree-sitter returned no tree for ${path}`);
      let imports: RawImport[];
      try {
        const jsx = extension === '.tsx' || extension === '.jsx';
        const { symbols, references } = this.extract(tree, query, path, jsx);
        batch.symbols.push(...symbols);
        batch.references.push(...references);
        imports = rawImports(tree.rootNode);
      } finally {
        tree.delete(); // WASM memory is not garbage-collected
      }
      for (const { specifier, names } of imports) {
        batch.imports.push({
          fromPath: path,
          ...(await resolve(path, specifier)),
          names,
          indexer: this.id,
          indexerVersion: this.version,
          confidence: 'exact',
        });
      }
    }
    return batch;
  }

  async dispose(): Promise<void> {
    // Parsers live in the process-wide pool and are shared by every indexer instance.
  }

  private extract(
    tree: Tree,
    query: Query,
    path: string,
    jsx: boolean,
  ): { symbols: SymbolRecord[]; references: ReferenceRecord[] } {
    const definitions = new Map<number, Definition>();
    const uses = new Map<number, Use>();
    const exportedNames = new Set<string>();
    for (const match of query.matches(tree.rootNode)) {
      let node: Node | undefined;
      let nameNode: Node | undefined;
      let useKind: ReferenceKind | undefined;
      for (const c of match.captures) {
        if (c.name === 'export.local') exportedNames.add(c.node.text);
        else if (c.name === 'name') nameNode = c.node;
        else if (c.name.startsWith('definition.')) node = c.node;
        else useKind ??= REFERENCE_KINDS[c.name];
      }
      if (nameNode && useKind && !uses.has(nameNode.id) && isUse(nameNode, useKind)) {
        uses.set(nameNode.id, { node: nameNode, kind: useKind });
      }
      const name = nameNode?.text;
      if (!node || name === undefined || definitions.has(node.id)) continue;
      const kind = classify(node, name, jsx);
      if (kind) definitions.set(node.id, { node, name, kind });
    }

    // Duplicate ids (TypeScript overloads) keep the implementation: a definition with a body beats
    // a bodiless signature, then the widest span wins (most lines, then most characters).
    const byId = new Map<string, { record: SymbolRecord; rank: number[] }>();
    for (const def of definitions.values()) {
      const qualifiedName = qualify(def, definitions);
      const id = symbolId(path, def.kind, qualifiedName);
      const { node } = def;
      const rank = [
        SIGNATURES.has(node.type) ? 0 : 1,
        node.endPosition.row - node.startPosition.row,
        node.endIndex - node.startIndex,
      ];
      const existing = byId.get(id);
      if (existing && !outranks(rank, existing.rank)) continue;
      const record: SymbolRecord = {
        id,
        path,
        name: def.name,
        qualifiedName,
        kind: def.kind,
        exported: isExported(def, qualifiedName, exportedNames),
        signature: signature(node),
        span: spanOf(node),
        indexer: this.id,
        indexerVersion: this.version,
        confidence: 'exact',
      };
      byId.set(id, { record, rank });
    }
    const symbols = [...byId.values()].map((v) => v.record);
    const references = [...uses.values()].map(({ node, kind }): ReferenceRecord => {
      const span = spanOf(node);
      const enclosing = innermost(symbols, span);
      return {
        path,
        span,
        name: node.text,
        ...(enclosing && { enclosingSymbolId: enclosing.id }),
        kind,
        indexer: this.id,
        indexerVersion: this.version,
        confidence: 'name-match',
      };
    });
    return { symbols, references };
  }
}

/** Filters reference captures: plain names only, no type declarations, PascalCase JSX only. */
function isUse(name: Node, kind: ReferenceKind): boolean {
  if (!NAME_NODES.has(name.type)) return false; // e.g. `new (factory())()`
  if (kind === 'jsx') return PASCAL_CASE.test(name.text);
  if (kind === 'type') {
    const parent = name.parent;
    if (parent && TYPE_DECLARATIONS.has(parent.type)) {
      return parent.childForFieldName('name')?.id !== name.id;
    }
  }
  return true;
}

function spanOf(node: Node): Span {
  return {
    startLine: node.startPosition.row + 1,
    startCol: node.startPosition.column,
    endLine: node.endPosition.row + 1,
    endCol: node.endPosition.column,
  };
}

/** The symbol with the smallest span that contains `span`, if any. */
function innermost(symbols: SymbolRecord[], span: Span): SymbolRecord | undefined {
  let best: SymbolRecord | undefined;
  for (const s of symbols) {
    if (!contains(s.span, span)) continue;
    if (!best || contains(best.span, s.span)) best = s;
  }
  return best;
}

function contains(outer: Span, inner: Span): boolean {
  const before = (l1: number, c1: number, l2: number, c2: number) =>
    l1 < l2 || (l1 === l2 && c1 <= c2);
  return (
    before(outer.startLine, outer.startCol, inner.startLine, inner.startCol) &&
    before(inner.endLine, inner.endCol, outer.endLine, outer.endCol)
  );
}

/** True when rank `a` is strictly greater than rank `b`, compared element by element. */
function outranks(a: number[], b: number[]): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  }
  return false;
}

/** The symbol kind of a definition node, or undefined when it is not a symbol. */
function classify(node: Node, name: string, jsx: boolean): SymbolKind | undefined {
  const functionKind = (): SymbolKind => (jsx && PASCAL_CASE.test(name) ? 'component' : 'function');
  switch (node.type) {
    case 'class_declaration':
    case 'abstract_class_declaration':
      return 'class';
    case 'method_definition':
    case 'method_signature':
    case 'abstract_method_signature':
      return node.parent?.type === 'class_body' ? 'method' : undefined;
    case 'function_declaration':
    case 'generator_function_declaration':
    case 'function_signature':
      return functionKind();
    case 'variable_declarator': {
      const value = node.childForFieldName('value');
      if (value && FUNCTION_VALUES.has(value.type)) return functionKind();
      return isTopLevel(node) ? 'variable' : undefined;
    }
    case 'interface_declaration':
      return 'interface';
    case 'type_alias_declaration':
      return 'type';
    default:
      return undefined;
  }
}

function isTopLevel(declarator: Node): boolean {
  let statement = declarator.parent;
  if (statement?.parent?.type === 'export_statement') statement = statement.parent;
  return statement?.parent?.type === 'program';
}

/** Joins the names of the enclosing classes, functions and methods with `.`. */
function qualify(def: Definition, definitions: Map<number, Definition>): string {
  const names = [def.name];
  for (let n = def.node.parent; n; n = n.parent) {
    const outer = definitions.get(n.id);
    if (outer && ENCLOSING_KINDS.has(outer.kind)) names.unshift(outer.name);
  }
  return names.join('.');
}

function isExported(def: Definition, qualifiedName: string, exportedNames: Set<string>): boolean {
  if (def.kind === 'method') return false;
  const statement = def.node.type === 'variable_declarator' ? def.node.parent : def.node;
  if (statement?.parent?.type === 'export_statement') return true;
  return qualifiedName === def.name && exportedNames.has(def.name);
}

/** Repo-relative, forward slashes, no leading `./`. */
function normalizePath(path: string): string {
  const normalized = posix.normalize(path.replaceAll('\\', '/'));
  return normalized.startsWith('./') ? normalized.slice(2) : normalized;
}

/**
 * The definition's text up to its block body (so destructured parameters survive), first line
 * only, trimmed, at most 200 characters. Without a block body the first line is cut before a `{`.
 */
function signature(node: Node): string {
  const holder = node.type === 'variable_declarator' ? node.childForFieldName('value') : node;
  const body = holder?.childForFieldName('body');
  const text = node.text;
  const block = body && (body.type === 'statement_block' || body.type === 'class_body');
  const head = block ? text.slice(0, body.startIndex - node.startIndex) : text;
  const line = head.split('\n', 1)[0]!;
  const brace = block ? -1 : line.indexOf('{');
  return (brace === -1 ? line : line.slice(0, brace)).trim().slice(0, 200);
}
