export type IndexerId = 'tree-sitter' | 'scip' | 'ts-compiler' | string;
export type Confidence = 'exact' | 'import-resolved' | 'name-match';

export interface Span {
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
}

export interface Provenance {
  indexer: IndexerId;
  indexerVersion: string;
  confidence: Confidence;
}

export interface FileRecord {
  path: string; // repo-relative
  language: string; // 'typescript', 'javascript', ...
  contentHash: string; // sha256 of file bytes
}

export interface SymbolRecord extends Provenance {
  id: string; // stable: `${path}#${kind}:${qualifiedName}`
  path: string;
  name: string;
  qualifiedName: string; // e.g. BookingService.cancel
  kind: 'function' | 'method' | 'class' | 'interface' | 'type' | 'variable' | 'component';
  exported: boolean;
  signature?: string; // one line, for the agent
  span: Span;
}

export interface ReferenceRecord extends Provenance {
  path: string; // where the use is
  span: Span;
  name: string; // the name as written
  targetSymbolId?: string; // filled when resolved
  enclosingSymbolId?: string;
  kind: 'call' | 'read' | 'type' | 'jsx';
}

export interface ImportEdge extends Provenance {
  fromPath: string;
  toPath?: string; // repo file, if local
  toPackage?: string; // npm package, if external
  names: string[];
}

export interface RouteLink {
  path: string;
  route: string;
  via: 'page' | 'layout' | 'component';
}

export interface IndexBatch {
  files: FileRecord[];
  symbols: SymbolRecord[];
  references: ReferenceRecord[];
  imports: ImportEdge[];
  removedPaths: string[];
}

export type SymbolKind = SymbolRecord['kind'];
export type ReferenceKind = ReferenceRecord['kind'];

export const CONFIDENCE_RANK: Record<Confidence, number> = {
  exact: 3,
  'import-resolved': 2,
  'name-match': 1,
};

export function symbolId(path: string, kind: SymbolKind, qualifiedName: string): string {
  return `${path}#${kind}:${qualifiedName}`;
}
