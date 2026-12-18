import type { CodeSnippet } from '@qa/context';
import type { IndexQueries } from '@qa/graph';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

/** The MCP server name: its tools reach the reviewer as `mcp__verdictqa-index__<tool>`. */
export const INDEX_MCP_NAME = 'verdictqa-index';

const text = (value: string) => ({
  content: [{ type: 'text' as const, text: value || '(nothing found)' }],
});
const snippets = (found: CodeSnippet[]) =>
  text(found.map((s) => `--- ${s.path}:${s.range.start}-${s.range.end}\n${s.text}`).join('\n\n'));

const symbolArgs = {
  name: z.string().min(1).max(200).describe('The symbol name, e.g. totalPrice'),
  path: z
    .string()
    .max(500)
    .optional()
    .describe('The file it is defined in, when the name is ambiguous'),
};

/**
 * Read-only questions about the PR's code, answered from the code graph:
 * the reviewer asks these instead of grepping. Nothing here writes.
 */
export function createIndexMcpServer(queries: IndexQueries): McpServer {
  const server = new McpServer({ name: INDEX_MCP_NAME, version: '0.0.0' });

  server.registerTool(
    'get_definition',
    {
      description: "A symbol's definition at the PR head (up to 80 lines).",
      inputSchema: symbolArgs,
    },
    async ({ name, path }) => snippets(await queries.definition(name, path)),
  );
  server.registerTool(
    'find_references',
    {
      description: 'Code that uses a symbol, each with its enclosing function, best first.',
      inputSchema: { ...symbolArgs, limit: z.number().int().min(1).max(20).optional() },
    },
    async ({ name, path, limit }) => snippets(await queries.references(name, path, limit)),
  );
  server.registerTool(
    'get_tests',
    { description: 'Test files that use a symbol, one line each.', inputSchema: symbolArgs },
    async ({ name, path }) => snippets(await queries.tests(name, path)),
  );
  server.registerTool(
    'get_file_outline',
    {
      description: 'The symbols of a file at the PR head, with line ranges and signatures.',
      inputSchema: { path: z.string().min(1).max(500) },
    },
    async ({ path }) => text((await queries.outline(path)).join('\n')),
  );
  server.registerTool(
    'get_base_version',
    {
      description: 'Lines of a file as they were before the PR (its base commit), up to 200.',
      inputSchema: {
        path: z.string().min(1).max(500),
        start: z.number().int().min(1),
        end: z.number().int().min(1),
      },
    },
    async ({ path, start, end }) => {
      const snippet = await queries.base(path, start, end);
      return snippets(snippet ? [snippet] : []);
    },
  );
  return server;
}
