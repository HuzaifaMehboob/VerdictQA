import type { ImportEdge, IndexBatch, ReferenceRecord, RouteLink, SymbolRecord } from '@qa/context';

export interface GraphStore {
  applyBatch(repoId: number, commitSha: string, batch: IndexBatch): Promise<void>;
  getFileHashes(repoId: number): Promise<Map<string, string>>;
  findSymbols(
    repoId: number,
    q: { name?: string; path?: string; id?: string },
  ): Promise<SymbolRecord[]>;
  findReferences(repoId: number, targetSymbolIds: string[]): Promise<ReferenceRecord[]>;
  /** Every reference spelled `name`, in any file: callers are told apart by their imports. */
  findReferencesByName(repoId: number, name: string): Promise<ReferenceRecord[]>;
  findImporters(repoId: number, path: string): Promise<ImportEdge[]>;
  /** The imports a file makes. */
  findImports(repoId: number, fromPath: string): Promise<ImportEdge[]>;
  routesFor(repoId: number, paths: string[]): Promise<RouteLink[]>;
  replaceRoutes(repoId: number, links: RouteLink[]): Promise<void>;
}
