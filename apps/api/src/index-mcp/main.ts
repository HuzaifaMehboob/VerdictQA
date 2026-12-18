// The code graph as a stdio MCP server for one review: started by the reviewer's
// Claude Code call (see `indexMcpServer`), read-only, scoped to one repo and one
// checkout. Nothing may be printed to stdout except MCP messages.
import { FallbackSource, TreeSitterIndexer } from '@qa/context';
import { openDb } from '@qa/db';
import { DrizzleGraphStore, IndexQueries, IndexSource } from '@qa/graph';
import { gitCodeSearch, gitRepoReader } from '@qa/review';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createIndexMcpServer } from './server';

const env = z
  .object({
    QA_DB_PATH: z.string().min(1),
    INDEX_REPO_ID: z.coerce.number().int().positive(),
    INDEX_REPO_DIR: z.string().min(1),
    INDEX_BASE_SHA: z.string().regex(/^[0-9a-f]{40}$/),
    INDEX_CHANGED: z.string().transform((value) => z.array(z.string()).parse(JSON.parse(value))),
  })
  .parse(process.env);

const db = openDb(env.QA_DB_PATH);
const store = new DrizzleGraphStore(db);
const git = { repoDir: env.INDEX_REPO_DIR, baseSha: env.INDEX_BASE_SHA };
const reader = gitRepoReader(git);
const changedPaths = new Set(env.INDEX_CHANGED);
const head = new FallbackSource({
  reader,
  search: gitCodeSearch(git),
  indexer: new TreeSitterIndexer(),
});
const source = new IndexSource({ store, repoId: env.INDEX_REPO_ID, reader, head, changedPaths });
const queries = new IndexQueries({ store, repoId: env.INDEX_REPO_ID, source, changedPaths });

await createIndexMcpServer(queries).connect(new StdioServerTransport());
