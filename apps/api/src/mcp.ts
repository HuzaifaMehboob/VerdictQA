// VerdictQA as an MCP server (stdio), so Claude Code or another MCP client can
// read runs, re-run them, and list code review findings. Registered for this repo in .mcp.json; in Docker:
//   docker compose exec -T api verdictqa mcp
//
// It opens the database directly, so it has the same access as the person
// running it on this machine: every repo, no GitHub login. Never expose it
// over a network. Nothing may be printed to stdout except MCP messages.
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { openDb, ReviewStore, RunStore, schema } from '@qa/db';
import { loadDotEnv } from '@qa/engine';
import { loadConfig } from '@qa/shared';
import { z } from 'zod';
import { artifactsDirFor, dbPathFor } from './env';
import { repoRoot } from './root';
import { RESULT_FILTERS, requeueRun, runDetail, runSummary } from './run-views';

loadDotEnv(process.cwd());
const root = repoRoot();
const config = loadConfig({ cwd: root });
const db = openDb(dbPathFor(root, process.env.QA_DB_PATH));
const runs = new RunStore(db);
const reviews = new ReviewStore(db);
const artifactsDir = artifactsDirFor(root, process.env.QA_ARTIFACTS_DIR);
const publicUrl = (
  process.env.PUBLIC_URL ?? `http://localhost:${process.env.PORT ?? 3000}`
).replace(/\/+$/, '');

const json = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
});
const failure = (message: string) => ({
  content: [{ type: 'text' as const, text: message }],
  isError: true,
});

const server = new McpServer({ name: 'verdictqa', version: '0.0.0' });

server.registerTool(
  'list_runs',
  {
    title: 'List test runs',
    description:
      'Test runs of PRs, newest first (20 per page), with pass counts and cost. Filter by repo (owner/name), Jira ticket and result.',
    inputSchema: {
      repo: z.string().optional().describe('owner/name'),
      ticket: z.string().optional().describe('Jira key, e.g. PD-2'),
      result: z.enum(RESULT_FILTERS).optional(),
      page: z.number().int().positive().optional(),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ repo, ticket, result, page }) => {
    const repos = db
      .select({ name: schema.repos.name })
      .from(schema.repos)
      .all()
      .map((r) => r.name);
    const found = runs.list({
      repos,
      ...(repo && { repo }),
      ...(ticket && { ticket }),
      ...(result && { result }),
      page: page ?? 1,
    });
    return json({ ...found, runs: found.runs.map(runSummary) });
  },
);

server.registerTool(
  'get_run',
  {
    title: 'Show a test run',
    description:
      'One run: each acceptance criterion passed or failed, the triage verdict and reason, screenshots (a URL and a local file path), the generated Playwright test, and usage per step.',
    inputSchema: { id: z.number().int().positive() },
    annotations: { readOnlyHint: true },
  },
  async ({ id }) => {
    const run = runs.get(id);
    if (!run) return failure(`Run ${id} not found`);
    const detail = runDetail(run, { root, artifactsDir, jiraBaseUrl: config.jira.baseUrl });
    return json({
      ...detail,
      results: detail.results.map((result) => ({
        ...result,
        screenshots: result.screenshots.map((shot) => ({
          file: path.join(root, shot.path),
          url: shot.url && `${publicUrl}${shot.url}`,
        })),
      })),
    });
  },
);

server.registerTool(
  'rerun',
  {
    title: 'Re-run a test run',
    description:
      'Queues the same PR, commit and ticket again for the worker. Refused while the repo is switched off. Uses model calls when tests fail or need writing.',
    inputSchema: { id: z.number().int().positive() },
  },
  async ({ id }) => {
    const run = runs.get(id);
    if (!run) return failure(`Run ${id} not found`);
    try {
      return json({ ...requeueRun(db, run), note: 'The worker picks it up; check list_runs.' });
    } catch (error) {
      return failure((error as Error).message);
    }
  },
);

server.registerTool(
  'list_findings',
  {
    title: 'List code review findings',
    description:
      'Findings from VerdictQA code reviews of a repo (optionally one PR), newest review first: file, line, severity, kind, title, body, and the team feedback (👍/👎, addressed). Use it to fix what the review found.',
    inputSchema: {
      repo: z.string().describe('owner/name'),
      pr: z.number().int().positive().optional(),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ repo, pr }) => {
    const page = reviews.list({ repos: [repo], repo, pageSize: 100 });
    const matching = page.reviews.filter((review) => pr === undefined || review.pr === pr);
    return json(
      matching.map((review) => ({
        pr: review.pr,
        commit: review.headSha,
        reviewUrl: review.reviewUrl,
        confidence: review.confidence,
        findings: review.findings,
      })),
    );
  },
);

await server.connect(new StdioServerTransport());
