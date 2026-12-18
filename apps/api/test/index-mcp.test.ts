import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { IndexQueries } from '@qa/graph';
import { describe, expect, it } from 'vitest';
import { createIndexMcpServer } from '../src/index-mcp/server';

const snippet = { path: 'src/cart.ts', range: { start: 3, end: 6 }, text: 'checkout() {}' };
const queries = {
  definition: async () => [snippet],
  references: async (name: string) => (name === 'totalPrice' ? [snippet] : []),
  tests: async () => [],
  outline: async () => ['function checkout (lines 3-6)'],
  base: async () => null,
} as unknown as IndexQueries;

async function connect() {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createIndexMcpServer(queries).connect(serverSide);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(clientSide);
  return client;
}

const textOf = (result: unknown) =>
  (result as { content: { text: string }[] }).content.map((c) => c.text).join('');

describe('the code graph MCP server', () => {
  it('offers exactly the read-only graph tools', async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'find_references',
      'get_base_version',
      'get_definition',
      'get_file_outline',
      'get_tests',
    ]);
  });

  it('answers with path:lines headers, and says when nothing was found', async () => {
    const client = await connect();
    const found = await client.callTool({
      name: 'find_references',
      arguments: { name: 'totalPrice' },
    });
    expect(textOf(found)).toBe('--- src/cart.ts:3-6\ncheckout() {}');
    const none = await client.callTool({ name: 'get_tests', arguments: { name: 'x' } });
    expect(textOf(none)).toBe('(nothing found)');
    const outline = await client.callTool({
      name: 'get_file_outline',
      arguments: { path: 'src/cart.ts' },
    });
    expect(textOf(outline)).toBe('function checkout (lines 3-6)');
  });
});
