import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { repos } from './schema';

/**
 * The code graph (symbols, references, imports, routes), written by @qa/graph.
 * Every row belongs to a repo and is deleted with it.
 */

const repoId = () =>
  integer('repo_id')
    .notNull()
    .references(() => repos.id, { onDelete: 'cascade' });

/** Where an indexer's row came from. */
const provenance = () => ({
  indexer: text('indexer').notNull(),
  indexerVersion: text('indexer_version').notNull(),
  confidence: text('confidence', { enum: ['exact', 'import-resolved', 'name-match'] }).notNull(),
});

const span = () => ({
  startLine: integer('start_line').notNull(),
  startCol: integer('start_col').notNull(),
  endLine: integer('end_line').notNull(),
  endCol: integer('end_col').notNull(),
});

export const graphFiles = sqliteTable(
  'graph_files',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    repoId: repoId(),
    path: text('path').notNull(),
    language: text('language').notNull(),
    contentHash: text('content_hash').notNull(),
    indexedCommit: text('indexed_commit').notNull(),
  },
  (t) => [uniqueIndex('graph_files_repo_path').on(t.repoId, t.path)],
);

export const graphSymbols = sqliteTable(
  'graph_symbols',
  {
    repoId: repoId(),
    id: text('id').notNull(),
    path: text('path').notNull(),
    name: text('name').notNull(),
    qualifiedName: text('qualified_name').notNull(),
    kind: text('kind', {
      enum: ['function', 'method', 'class', 'interface', 'type', 'variable', 'component'],
    }).notNull(),
    exported: integer('exported', { mode: 'boolean' }).notNull(),
    signature: text('signature'),
    ...span(),
    ...provenance(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.id] }),
    index('graph_symbols_repo_name').on(t.repoId, t.name),
    index('graph_symbols_repo_path').on(t.repoId, t.path),
  ],
);

export const graphRefs = sqliteTable(
  'graph_refs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    repoId: repoId(),
    path: text('path').notNull(),
    ...span(),
    name: text('name').notNull(),
    targetSymbolId: text('target_symbol_id'),
    enclosingSymbolId: text('enclosing_symbol_id'),
    kind: text('kind', { enum: ['call', 'read', 'type', 'jsx'] }).notNull(),
    ...provenance(),
  },
  (t) => [
    index('graph_refs_repo_target').on(t.repoId, t.targetSymbolId),
    index('graph_refs_repo_name').on(t.repoId, t.name),
    index('graph_refs_repo_path').on(t.repoId, t.path),
  ],
);

export const graphImports = sqliteTable(
  'graph_imports',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    repoId: repoId(),
    fromPath: text('from_path').notNull(),
    toPath: text('to_path'),
    toPackage: text('to_package'),
    names: text('names', { mode: 'json' }).$type<string[]>().notNull(),
    ...provenance(),
  },
  (t) => [
    index('graph_imports_repo_to').on(t.repoId, t.toPath),
    index('graph_imports_repo_from').on(t.repoId, t.fromPath),
  ],
);

export const graphRoutes = sqliteTable(
  'graph_routes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    repoId: repoId(),
    path: text('path').notNull(),
    route: text('route').notNull(),
    via: text('via', { enum: ['page', 'layout', 'component'] }).notNull(),
  },
  (t) => [index('graph_routes_repo_path').on(t.repoId, t.path)],
);

/** One indexing pass over a repo. Nothing writes these yet. */
export const graphIndexRuns = sqliteTable(
  'graph_index_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    repoId: repoId(),
    commitSha: text('commit_sha').notNull(),
    indexer: text('indexer').notNull(),
    indexerVersion: text('indexer_version').notNull(),
    mode: text('mode', { enum: ['full', 'incremental'] }).notNull(),
    files: integer('files').notNull(),
    durationMs: integer('duration_ms').notNull(),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (t) => [index('graph_index_runs_repo_created').on(t.repoId, t.createdAt)],
);
