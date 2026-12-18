import type {
  ReferenceKind,
  ReferenceRecord,
  RouteLink,
  SymbolKind,
  SymbolRecord,
} from '@qa/context';

export interface CallerHit {
  reference: ReferenceRecord;
  caller?: SymbolRecord;
  depth: number;
}

export type SymbolWithSource = SymbolRecord & { source?: string };

export interface RankedFile {
  path: string;
  score: number;
}

export interface GraphNode {
  id: string;
  kind: 'file' | SymbolKind;
  label: string;
  path: string;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: 'import' | ReferenceKind;
}

export interface CodeGraph {
  findCallers(symbolId: string, opts?: { depth?: number; limit?: number }): Promise<CallerHit[]>;
  getSymbol(idOrName: string, opts?: { withSource?: boolean }): Promise<SymbolWithSource | null>;
  symbolsInRange(path: string, startLine: number, endLine: number): Promise<SymbolRecord[]>;
  relatedFiles(path: string, opts?: { limit?: number }): Promise<RankedFile[]>;
  repoMap(opts: { tokenBudget: number; focusPaths?: string[] }): Promise<string>;
  routesAffected(paths: string[]): Promise<RouteLink[]>;
  blastRadius(paths: string[]): Promise<{ callers: number; files: number; routes: number }>;
  subgraph(path: string, depth: number): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }>; // dashboard
}
