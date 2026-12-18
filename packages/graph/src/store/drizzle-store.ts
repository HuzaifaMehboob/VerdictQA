import type { Db } from '@qa/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { GraphStore } from '../core/store.js';
import type { ImportEdge, IndexBatch, ReferenceRecord, RouteLink, SymbolRecord } from '@qa/context';
import { graphFiles, graphImports, graphRefs, graphRoutes, graphSymbols } from './schema.js';

/** Rows per statement and ids per IN list: keeps every statement under SQLite's bound-variable limit. */
const CHUNK = 500;

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

type SymbolRow = typeof graphSymbols.$inferSelect;
type RefRow = typeof graphRefs.$inferSelect;
type ImportRow = typeof graphImports.$inferSelect;

function toSymbol(r: SymbolRow): SymbolRecord {
  return {
    id: r.id,
    path: r.path,
    name: r.name,
    qualifiedName: r.qualifiedName,
    kind: r.kind,
    exported: r.exported,
    ...(r.signature !== null && { signature: r.signature }),
    span: { startLine: r.startLine, startCol: r.startCol, endLine: r.endLine, endCol: r.endCol },
    indexer: r.indexer,
    indexerVersion: r.indexerVersion,
    confidence: r.confidence,
  };
}

function toReference(r: RefRow): ReferenceRecord {
  return {
    path: r.path,
    span: { startLine: r.startLine, startCol: r.startCol, endLine: r.endLine, endCol: r.endCol },
    name: r.name,
    ...(r.targetSymbolId !== null && { targetSymbolId: r.targetSymbolId }),
    ...(r.enclosingSymbolId !== null && { enclosingSymbolId: r.enclosingSymbolId }),
    kind: r.kind,
    indexer: r.indexer,
    indexerVersion: r.indexerVersion,
    confidence: r.confidence,
  };
}

function toImport(r: ImportRow): ImportEdge {
  return {
    fromPath: r.fromPath,
    ...(r.toPath !== null && { toPath: r.toPath }),
    ...(r.toPackage !== null && { toPackage: r.toPackage }),
    names: r.names,
    indexer: r.indexer,
    indexerVersion: r.indexerVersion,
    confidence: r.confidence,
  };
}

/** Graph store on the QA agent's SQLite database. */
export class DrizzleGraphStore implements GraphStore {
  constructor(private readonly db: Db) {}

  async applyBatch(repoId: number, commitSha: string, batch: IndexBatch): Promise<void> {
    const written = new Set(batch.files.map((f) => f.path));
    for (const path of batch.removedPaths) {
      if (written.has(path)) throw new Error(`applyBatch: ${path} is both written and removed`);
    }
    const rows = [
      ...batch.symbols.map((s) => s.path),
      ...batch.references.map((r) => r.path),
      ...batch.imports.map((i) => i.fromPath),
    ];
    for (const path of rows) {
      if (!written.has(path)) throw new Error(`applyBatch: ${path} has rows but is not in files`);
    }
    for (const path of [...written, ...batch.removedPaths, ...rows]) {
      if (!isRepoRelative(path)) throw new Error(`applyBatch: ${path} is not a normalized path`);
    }

    const touched = [...written, ...batch.removedPaths];
    this.db.transaction((tx) => {
      for (const paths of chunks(touched)) {
        tx.delete(graphSymbols)
          .where(and(eq(graphSymbols.repoId, repoId), inArray(graphSymbols.path, paths)))
          .run();
        tx.delete(graphRefs)
          .where(and(eq(graphRefs.repoId, repoId), inArray(graphRefs.path, paths)))
          .run();
        tx.delete(graphImports)
          .where(and(eq(graphImports.repoId, repoId), inArray(graphImports.fromPath, paths)))
          .run();
      }
      for (const paths of chunks(batch.removedPaths)) {
        tx.delete(graphFiles)
          .where(and(eq(graphFiles.repoId, repoId), inArray(graphFiles.path, paths)))
          .run();
      }
      for (const files of chunks(batch.files)) {
        tx.insert(graphFiles)
          .values(files.map((f) => ({ ...f, repoId, indexedCommit: commitSha })))
          .onConflictDoUpdate({
            target: [graphFiles.repoId, graphFiles.path],
            set: {
              language: sql`excluded.language`,
              contentHash: sql`excluded.content_hash`,
              indexedCommit: sql`excluded.indexed_commit`,
            },
          })
          .run();
      }
      for (const symbols of chunks(batch.symbols)) {
        tx.insert(graphSymbols)
          .values(
            symbols.map(({ span, signature, ...s }) => ({
              ...s,
              ...span,
              signature: signature ?? null,
              repoId,
            })),
          )
          .run();
      }
      for (const refs of chunks(batch.references)) {
        tx.insert(graphRefs)
          .values(
            refs.map(({ span, targetSymbolId, enclosingSymbolId, ...r }) => ({
              ...r,
              ...span,
              targetSymbolId: targetSymbolId ?? null,
              enclosingSymbolId: enclosingSymbolId ?? null,
              repoId,
            })),
          )
          .run();
      }
      for (const imports of chunks(batch.imports)) {
        tx.insert(graphImports)
          .values(
            imports.map(({ toPath, toPackage, ...i }) => ({
              ...i,
              toPath: toPath ?? null,
              toPackage: toPackage ?? null,
              repoId,
            })),
          )
          .run();
      }
    });
  }

  async getFileHashes(repoId: number): Promise<Map<string, string>> {
    const rows = this.db
      .select({ path: graphFiles.path, contentHash: graphFiles.contentHash })
      .from(graphFiles)
      .where(eq(graphFiles.repoId, repoId))
      .all();
    return new Map(rows.map((r) => [r.path, r.contentHash]));
  }

  async findSymbols(
    repoId: number,
    q: { name?: string; path?: string; id?: string },
  ): Promise<SymbolRecord[]> {
    if (q.name === undefined && q.path === undefined && q.id === undefined) {
      throw new Error('findSymbols needs name, path or id');
    }
    const where = [eq(graphSymbols.repoId, repoId)];
    if (q.name !== undefined) where.push(eq(graphSymbols.name, q.name));
    if (q.path !== undefined) where.push(eq(graphSymbols.path, q.path));
    if (q.id !== undefined) where.push(eq(graphSymbols.id, q.id));
    return this.db
      .select()
      .from(graphSymbols)
      .where(and(...where))
      .all()
      .map(toSymbol);
  }

  async findReferences(repoId: number, targetSymbolIds: string[]): Promise<ReferenceRecord[]> {
    const out: ReferenceRecord[] = [];
    for (const ids of chunks(targetSymbolIds)) {
      const rows = this.db
        .select()
        .from(graphRefs)
        .where(and(eq(graphRefs.repoId, repoId), inArray(graphRefs.targetSymbolId, ids)))
        .all();
      out.push(...rows.map(toReference));
    }
    return out;
  }

  async findReferencesByName(repoId: number, name: string): Promise<ReferenceRecord[]> {
    return this.db
      .select()
      .from(graphRefs)
      .where(and(eq(graphRefs.repoId, repoId), eq(graphRefs.name, name)))
      .orderBy(graphRefs.path, graphRefs.startLine)
      .all()
      .map(toReference);
  }

  async findImporters(repoId: number, path: string): Promise<ImportEdge[]> {
    return this.db
      .select()
      .from(graphImports)
      .where(and(eq(graphImports.repoId, repoId), eq(graphImports.toPath, path)))
      .all()
      .map(toImport);
  }

  async findImports(repoId: number, fromPath: string): Promise<ImportEdge[]> {
    return this.db
      .select()
      .from(graphImports)
      .where(and(eq(graphImports.repoId, repoId), eq(graphImports.fromPath, fromPath)))
      .all()
      .map(toImport);
  }

  async routesFor(repoId: number, paths: string[]): Promise<RouteLink[]> {
    const out: RouteLink[] = [];
    for (const chunk of chunks(paths)) {
      const rows = this.db
        .select({ path: graphRoutes.path, route: graphRoutes.route, via: graphRoutes.via })
        .from(graphRoutes)
        .where(and(eq(graphRoutes.repoId, repoId), inArray(graphRoutes.path, chunk)))
        .all();
      out.push(...rows);
    }
    return out;
  }

  async replaceRoutes(repoId: number, links: RouteLink[]): Promise<void> {
    this.db.transaction((tx) => {
      tx.delete(graphRoutes).where(eq(graphRoutes.repoId, repoId)).run();
      for (const chunk of chunks(links)) {
        tx.insert(graphRoutes)
          .values(chunk.map((l) => ({ ...l, repoId })))
          .run();
      }
    });
  }
}

/** Repo-relative with forward slashes: no leading `./` or `/`, no backslash, no `..` segment. */
function isRepoRelative(path: string): boolean {
  return !/^(\.\/|\/)/.test(path) && !path.includes('\\') && !path.split('/').includes('..');
}
