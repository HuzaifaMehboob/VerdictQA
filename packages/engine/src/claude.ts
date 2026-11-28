import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { z } from 'zod';

/**
 * Calls Claude through Claude Code in headless mode, using the subscription
 * the local `claude` CLI is logged in with:
 *
 *   claude -p --model <model> --output-format json   (prompt on stdin)
 *
 * The call is stripped down to a plain text generator: no tools, no MCP
 * servers, no settings/hooks/plugins, our own system prompt, no saved session,
 * and it runs in the temp folder so no project CLAUDE.md is picked up.
 */

export interface AskClaudeRequest {
  model: string;
  prompt: string;
  /** Replaces Claude Code's default system prompt. */
  system?: string;
  /** Short name for the log line, e.g. "parse PD-1". */
  label?: string;
}

export interface ClaudeAnswer {
  text: string;
  model: string;
  /** Wall-clock time of the whole CLI call. */
  durationMs: number;
  /** As reported by Claude Code (list price; a subscription is not billed per call). */
  costUsd?: number;
}

/** Sends a prompt and returns the answer text. The engine's steps depend on this, not on the CLI. */
export type Ask = (request: AskClaudeRequest) => Promise<string>;

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type ProcessRunner = (
  command: string,
  args: string[],
  input: string,
  options: { cwd: string; timeoutMs: number },
) => Promise<ProcessResult>;

export interface AskClaudeOptions {
  /** Injected for tests. Defaults to spawning the CLI. */
  run?: ProcessRunner;
  /** CLI to run. Defaults to `$QA_CLAUDE_BIN` or `claude`. */
  command?: string;
  timeoutMs?: number;
  log?: (line: string) => void;
}

export class ClaudeError extends Error {
  override name = 'ClaudeError';
}

export const DEFAULT_SYSTEM_PROMPT =
  'You are one step of an automated QA tool. Follow the instructions exactly and reply with only the requested output.';

const resultSchema = z.object({
  type: z.literal('result'),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  total_cost_usd: z.number().optional(),
});

export function claudeArgs(model: string, system: string): string[] {
  return [
    '-p',
    '--model',
    model,
    '--output-format',
    'json',
    '--tools',
    '',
    '--strict-mcp-config',
    '--setting-sources',
    '',
    '--no-session-persistence',
    '--system-prompt',
    system,
  ];
}

export async function askClaude(
  request: AskClaudeRequest,
  options: AskClaudeOptions = {},
): Promise<ClaudeAnswer> {
  const run = options.run ?? spawnProcess;
  const command = options.command ?? process.env.QA_CLAUDE_BIN ?? 'claude';
  const args = claudeArgs(request.model, request.system ?? DEFAULT_SYSTEM_PROMPT);
  const label = request.label ? `${request.label} ` : '';

  const started = performance.now();
  const output = await run(command, args, request.prompt, {
    cwd: tmpdir(),
    timeoutMs: options.timeoutMs ?? 5 * 60_000,
  });
  const durationMs = Math.round(performance.now() - started);

  const parsed = parseResult(output);
  if (parsed.is_error || parsed.subtype !== 'success' || parsed.result === undefined) {
    throw new ClaudeError(
      `Claude (${request.model}) ${label}failed: ${parsed.result ?? parsed.subtype}`,
    );
  }

  const cost = parsed.total_cost_usd === undefined ? '' : ` ~$${parsed.total_cost_usd.toFixed(4)}`;
  options.log?.(`claude ${label}${request.model} ${(durationMs / 1000).toFixed(1)}s${cost}`);

  return {
    text: parsed.result,
    model: request.model,
    durationMs,
    costUsd: parsed.total_cost_usd,
  };
}

/** Wraps {@link askClaude} as an {@link Ask}. */
export function claudeAsk(options: AskClaudeOptions = {}): Ask {
  return async (request) => (await askClaude(request, options)).text;
}

function parseResult(output: ProcessResult): z.infer<typeof resultSchema> {
  let json: unknown;
  try {
    json = JSON.parse(output.stdout);
  } catch {
    const detail = (output.stderr || output.stdout).trim().slice(0, 500);
    throw new ClaudeError(
      `Claude Code exited with code ${output.code} without a JSON result.${detail ? ` Output: ${detail}` : ''}`,
    );
  }
  const result = resultSchema.safeParse(json);
  if (!result.success) {
    throw new ClaudeError(`Unexpected Claude Code output: ${output.stdout.slice(0, 300)}`);
  }
  return result.data;
}

const spawnProcess: ProcessRunner = (command, args, input, { cwd, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true, stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new ClaudeError(`Claude Code did not answer within ${timeoutMs / 1000}s.`));
    }, timeoutMs);

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        error.code === 'ENOENT'
          ? new ClaudeError(
              `Could not find the Claude Code CLI ("${command}"). Install it, run \`claude\` once to log in, or set QA_CLAUDE_BIN.`,
            )
          : error,
      );
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });

    child.stdin.end(input, 'utf8');
  });
