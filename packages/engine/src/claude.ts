import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  childEnv,
  ProcessTimeoutError,
  runProcess,
  type ProcessResult,
  type ProcessRunner,
} from './process';

/**
 * Calls Claude through Claude Code in headless mode, using the subscription
 * the local `claude` CLI is logged in with:
 *
 *   claude -p --model <model> --input-format stream-json --output-format stream-json
 *
 * The prompt goes in on stdin as one stream-json user message, so it can carry
 * images (e.g. a failure screenshot) next to the text. The call is stripped
 * down to a plain text generator: no tools, no MCP servers, no
 * settings/hooks/plugins, our own system prompt, no saved session, and it runs
 * in the temp folder so no project CLAUDE.md is picked up. The code reviewer
 * is the one exception: it gets read-only tools and runs in the PR's checkout.
 */

/** The engine step a call belongs to, for usage reporting. */
export type UsageStep = 'parse' | 'plan' | 'repair' | 'summarize' | 'review' | 'overview';

export interface AskClaudeRequest {
  model: string;
  prompt: string;
  /** Replaces Claude Code's default system prompt. */
  system?: string;
  /** Image files (PNG, JPEG, GIF, WebP) sent before the prompt text. */
  images?: string[];
  step?: UsageStep;
  /** Short name for the log line, e.g. "parse PD-1". */
  label?: string;
  /**
   * Built-in Claude Code tools the call may use, e.g. ["Read", "Grep", "Glob"]
   * for the code reviewer. None by default: a plain text generator.
   */
  tools?: string[];
  /** Folder the call runs in (what the tools can read). Defaults to the temp folder. */
  cwd?: string;
  /** Most model turns a call with tools may take; it fails with {@link MaxTurnsError} past it. */
  maxTurns?: number;
  /**
   * MCP servers for this call only (with tools): every tool they offer is allowed.
   * With `--strict-mcp-config`, no other MCP server is loaded.
   */
  mcpServers?: Record<string, McpServerConfig>;
}

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

export interface ClaudeAnswer {
  text: string;
  model: string;
  /** Wall-clock time of the whole CLI call. */
  durationMs: number;
  /** As reported by Claude Code (list price; a subscription is not billed per call). */
  costUsd?: number;
  tokens: TokenUsage;
  /** Model turns inside the call (more than 1 when the reviewer uses tools). */
  turns?: number;
  /** Repo-relative paths the call's `Read` tool opened, in call order (for the eval harness). */
  reads?: string[];
}

/** Sends a prompt and returns the answer text. The engine's steps depend on this, not on the CLI. */
export type Ask = (request: AskClaudeRequest) => Promise<string>;

export interface AskClaudeOptions {
  /** Injected for tests. Defaults to spawning the CLI. */
  run?: ProcessRunner;
  /** CLI to run. Defaults to `$QA_CLAUDE_BIN` or `claude`. */
  command?: string;
  timeoutMs?: number;
  log?: (line: string) => void;
}

/** A stdio MCP server, as in an `.mcp.json` entry. */
export interface McpServerConfig {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/** `--mcp-config` (inline JSON) and the allowed tools for the given servers; nothing without servers. */
export function mcpArgs(servers?: Record<string, McpServerConfig>): string[] {
  const names = Object.keys(servers ?? {});
  if (names.length === 0) return [];
  return [
    '--mcp-config',
    JSON.stringify({ mcpServers: servers }),
    '--allowedTools',
    names.map((name) => `mcp__${name}__*`).join(','),
  ];
}

export class ClaudeError extends Error {
  override name = 'ClaudeError';
}

/** A call with tools used up its `maxTurns` before answering. */
export class MaxTurnsError extends ClaudeError {
  override name = 'MaxTurnsError';
}

export const DEFAULT_SYSTEM_PROMPT =
  'You are one step of an automated QA tool. Follow the instructions exactly and reply with only the requested output.';

const resultSchema = z.object({
  type: z.literal('result'),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  total_cost_usd: z.number().optional(),
  num_turns: z.number().optional(),
  usage: z
    .object({
      input_tokens: z.number().default(0),
      output_tokens: z.number().default(0),
      cache_read_input_tokens: z.number().default(0),
      cache_creation_input_tokens: z.number().default(0),
    })
    .optional(),
});

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

export function claudeArgs(
  model: string,
  system: string,
  tools: string[] = [],
  maxTurns?: number,
): string[] {
  // Each tool only inside the working folder (the PR's checkout): outside it, reads are refused.
  const allowed =
    tools.length > 0 ? ['--allowedTools', tools.map((tool) => `${tool}(./**)`).join(',')] : [];
  // A turn limit only matters when tools can make the call loop.
  const turns = tools.length > 0 && maxTurns ? ['--max-turns', String(maxTurns)] : [];
  return [
    '-p',
    '--model',
    model,
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--tools',
    tools.join(','),
    ...allowed,
    ...turns,
    '--strict-mcp-config',
    '--setting-sources',
    '',
    '--no-session-persistence',
    '--system-prompt',
    system,
  ];
}

/** The stdin line: one user message with the images first, then the prompt. */
export async function userMessage(prompt: string, images: string[] = []): Promise<string> {
  const imageBlocks = await Promise.all(
    images.map(async (file) => {
      const mediaType = IMAGE_TYPES[path.extname(file).toLowerCase()];
      if (!mediaType) throw new ClaudeError(`Unsupported image type: ${file}`);
      const data = (await readFile(file)).toString('base64');
      return { type: 'image', source: { type: 'base64', media_type: mediaType, data } };
    }),
  );
  const content = [...imageBlocks, { type: 'text', text: prompt }];
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`;
}

export async function askClaude(
  request: AskClaudeRequest,
  options: AskClaudeOptions = {},
): Promise<ClaudeAnswer> {
  const run = options.run ?? runProcess;
  const command = options.command ?? process.env.QA_CLAUDE_BIN ?? 'claude';
  const args = [
    ...claudeArgs(
      request.model,
      request.system ?? DEFAULT_SYSTEM_PROMPT,
      request.tools,
      request.maxTurns,
    ),
    // MCP servers only for calls that may use tools.
    ...(request.tools?.length ? mcpArgs(request.mcpServers) : []),
  ];
  const label = request.label ? `${request.label} ` : '';
  const input = await userMessage(request.prompt, request.images);

  const started = performance.now();
  const output = await run(command, args, {
    cwd: request.cwd ?? tmpdir(),
    input,
    // Its login and the system variables only; the app's secrets stay out of reach.
    env: childEnv((name) => /^(CLAUDE|ANTHROPIC)_/.test(name)),
    // A call with tools reads the repo over several turns, so it gets longer.
    timeoutMs: options.timeoutMs ?? (request.tools?.length ? 10 : 5) * 60_000,
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      throw new ClaudeError(
        `Could not find the Claude Code CLI ("${command}"). Install it, run \`claude\` once to log in, or set QA_CLAUDE_BIN.`,
      );
    }
    if (error instanceof ProcessTimeoutError) throw new ClaudeError(error.message);
    throw error;
  });
  const durationMs = Math.round(performance.now() - started);

  const parsed = parseResult(output);
  if (parsed.subtype === 'error_max_turns') {
    throw new MaxTurnsError(
      `Claude (${request.model}) ${label}used all ${request.maxTurns ?? '?'} turns without answering.`,
    );
  }
  if (parsed.is_error || parsed.subtype !== 'success' || parsed.result === undefined) {
    throw new ClaudeError(
      `Claude (${request.model}) ${label}failed: ${parsed.result ?? parsed.subtype}`,
    );
  }

  const cost = parsed.total_cost_usd === undefined ? '' : ` ~$${parsed.total_cost_usd.toFixed(4)}`;
  options.log?.(`claude ${label}${request.model} ${(durationMs / 1000).toFixed(1)}s${cost}`);

  const usage = parsed.usage;
  const reads = readPaths(output.stdout, request.cwd ?? tmpdir());
  return {
    text: parsed.result,
    model: request.model,
    durationMs,
    costUsd: parsed.total_cost_usd,
    tokens: {
      input: usage?.input_tokens ?? 0,
      output: usage?.output_tokens ?? 0,
      cacheRead: usage?.cache_read_input_tokens ?? 0,
      cacheCreation: usage?.cache_creation_input_tokens ?? 0,
    },
    ...(parsed.num_turns !== undefined && { turns: parsed.num_turns }),
    reads,
  };
}

/** Wraps {@link askClaude} as an {@link Ask}. */
export function claudeAsk(options: AskClaudeOptions = {}): Ask {
  return async (request) => (await askClaude(request, options)).text;
}

const assistantSchema = z.object({
  type: z.literal('assistant'),
  message: z.object({ content: z.array(z.unknown()).default([]) }),
});

const readSchema = z.object({
  type: z.literal('tool_use'),
  name: z.literal('Read'),
  input: z.object({ file_path: z.string() }),
});

/** The `Read` inputs of the `assistant` events, relative to `cwd`; paths outside it are dropped. */
function readPaths(stdout: string, cwd: string): string[] {
  const reads: string[] = [];
  for (const line of stdout.split('\n')) {
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      continue;
    }
    const event = assistantSchema.safeParse(json);
    if (!event.success) continue;
    for (const block of event.data.message.content) {
      const read = readSchema.safeParse(block);
      if (!read.success || !path.isAbsolute(read.data.input.file_path)) continue;
      const relative = path.relative(cwd, read.data.input.file_path);
      const outside = relative === '..' || relative.startsWith(`..${path.sep}`);
      if (relative && !outside && !path.isAbsolute(relative)) {
        reads.push(relative.split(path.sep).join('/'));
      }
    }
  }
  return reads;
}

/** Finds the final `result` event among the stream-json lines. */
function parseResult(output: ProcessResult): z.infer<typeof resultSchema> {
  const lines = output.stdout.split('\n').filter((line) => line.trim());
  for (const line of lines.reverse()) {
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      continue;
    }
    const result = resultSchema.safeParse(json);
    if (result.success) return result.data;
  }
  const detail = (output.stderr || output.stdout).trim().slice(-500);
  throw new ClaudeError(
    `Claude Code exited with code ${output.code} without a result.${detail ? ` Output: ${detail}` : ''}`,
  );
}
