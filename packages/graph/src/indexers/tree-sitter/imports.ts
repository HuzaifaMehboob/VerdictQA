import { posix } from 'node:path';
import type { Node } from 'web-tree-sitter';

/** One `import ... from` or `export ... from` statement, before its specifier is resolved. */
export interface RawImport {
  specifier: string;
  names: string[];
}

export interface ResolvedTarget {
  toPath?: string;
  toPackage?: string;
}

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const JS_TO_TS: Record<string, string> = {
  '.js': '.ts',
  '.jsx': '.tsx',
  '.mjs': '.mts',
  '.cjs': '.cts',
};

/** Static imports and re-exports of a file, in source order. */
export function rawImports(root: Node): RawImport[] {
  const out: RawImport[] = [];
  for (const statement of root.namedChildren) {
    if (!statement) continue;
    if (statement.type !== 'import_statement' && statement.type !== 'export_statement') continue;
    const source = statement.childForFieldName('source');
    if (!source) continue; // local `export { a }`, `export const ...`, `import x = require(...)`
    const specifier = unquote(source.text);
    if (specifier) out.push({ specifier, names: importNames(statement) });
  }
  return out;
}

function importNames(statement: Node): string[] {
  const names: string[] = [];
  const specifiers = (list: Node) => {
    for (const s of list.namedChildren) {
      if (s?.type !== 'import_specifier' && s?.type !== 'export_specifier') continue;
      const name = s.childForFieldName('name'); // absent in half-written code
      if (!name) continue;
      const alias = s.childForFieldName('alias');
      names.push(alias ? `${unquote(name.text)} as ${unquote(alias.text)}` : unquote(name.text));
    }
  };
  for (const child of statement.namedChildren) {
    if (!child) continue;
    if (child.type === 'import_clause') {
      for (const part of child.namedChildren) {
        if (part?.type === 'identifier') names.push(`default as ${part.text}`);
        else if (part?.type === 'namespace_import') names.push(namespace(part));
        else if (part?.type === 'named_imports') specifiers(part);
      }
    } else if (child.type === 'export_clause') {
      specifiers(child);
    } else if (child.type === 'namespace_export') {
      names.push(namespace(child));
    }
  }
  // `export * from '...'` has no clause, only a `*` token directly under the statement.
  if (statement.type === 'export_statement' && statement.children.some((c) => c?.type === '*')) {
    names.push('*');
  }
  return names;
}

/** `* as ns` for a `namespace_import` or `namespace_export`. */
function namespace(node: Node): string {
  const local = node.namedChildren[0];
  return local ? `* as ${unquote(local.text)}` : '*';
}

function unquote(text: string): string {
  return /^(['"]).*\1$/s.test(text) ? text.slice(1, -1) : text;
}

function isRelative(specifier: string): boolean {
  return (
    specifier === '.' ||
    specifier === '..' ||
    specifier.startsWith('./') ||
    specifier.startsWith('../')
  );
}

/**
 * Returns a resolver for one `index()` call. Relative specifiers resolve to repo files that
 * `readFile` can read (answers cached); everything else, `@/` aliases included, is a package.
 */
export function createResolver(
  readFile: (path: string) => Promise<string>,
): (fromPath: string, specifier: string) => Promise<ResolvedTarget> {
  const exists = new Map<string, Promise<boolean>>();
  const fileExists = (path: string) => {
    let answer = exists.get(path);
    if (!answer) {
      answer = Promise.resolve()
        .then(() => readFile(path))
        .then(
          () => true,
          () => false,
        );
      exists.set(path, answer);
    }
    return answer;
  };

  return async (fromPath, specifier) => {
    if (!isRelative(specifier)) return { toPackage: specifier };
    const target = posix
      .normalize(posix.join(posix.dirname(fromPath), specifier))
      .replace(/\/+$/, '');
    if (target === '..' || target.startsWith('../')) return {}; // escapes the repo root
    for (const candidate of candidates(target)) {
      if (await fileExists(candidate)) return { toPath: candidate };
    }
    return {};
  };
}

/** Repo-relative paths to try for a normalized target, in order. */
function candidates(target: string): string[] {
  const out: string[] = [];
  const extension = posix.extname(target);
  if (EXTENSIONS.includes(extension)) out.push(target);
  const swapped = JS_TO_TS[extension];
  if (swapped) out.push(target.slice(0, -extension.length) + swapped);
  if (target !== '.') out.push(...EXTENSIONS.map((e) => target + e));
  out.push(...EXTENSIONS.map((e) => posix.join(target, `index${e}`)));
  return out;
}
