import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  askClaude,
  ClaudeError,
  DEFAULT_SYSTEM_PROMPT,
  MaxTurnsError,
  mcpArgs,
  userMessage,
} from '../src/claude';
import type { ProcessRunner } from '../src/process';

/** What Claude Code prints with --output-format stream-json: one JSON event per line, `result` last. */
const stream = (result: Record<string, unknown>) =>
  [
    JSON.stringify({ type: 'system', subtype: 'init' }),
    JSON.stringify({ type: 'assistant', message: {} }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, ...result }),
  ].join('\n');

const success = (text: string) =>
  stream({
    result: text,
    total_cost_usd: 0.0012,
    num_turns: 3,
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 20,
    },
  });

function fakeRunner(stdout: string, code = 0) {
  return vi.fn<ProcessRunner>(async () => ({ code, stdout, stderr: '' }));
}

describe('askClaude', () => {
  it('runs claude -p headless with stream-json and returns text, cost and tokens', async () => {
    const run = fakeRunner(success('pong'));
    const log = vi.fn();

    const answer = await askClaude(
      { model: 'claude-haiku-5-5', prompt: 'Reply with: pong', label: 'smoke' },
      { run, log, command: 'claude' },
    );

    expect(answer).toMatchObject({
      text: 'pong',
      model: 'claude-haiku-5-5',
      costUsd: 0.0012,
      tokens: { input: 10, output: 5, cacheRead: 100, cacheCreation: 20 },
      turns: 3,
    });

    const [command, args, options] = run.mock.calls[0]!;
    expect(command).toBe('claude');
    expect(args).toEqual([
      '-p',
      '--model',
      'claude-haiku-5-5',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--tools',
      '',
      '--strict-mcp-config',
      '--setting-sources',
      '',
      '--no-session-persistence',
      '--system-prompt',
      DEFAULT_SYSTEM_PROMPT,
    ]);
    expect(JSON.parse(options.input!)).toEqual({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'Reply with: pong' }] },
    });
    expect(options.cwd).toBe(tmpdir());
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^claude smoke claude-haiku-5-5 \d+\.\ds ~\$0\.0012$/),
    );
  });

  it('gives read-only tools and a working folder only when asked (the code reviewer)', async () => {
    const run = fakeRunner(success('{}'));
    await askClaude(
      { model: 'm', prompt: 'p', tools: ['Read', 'Grep', 'Glob'], cwd: '/work/repo' },
      { run },
    );
    const [, args, options] = run.mock.calls[0]!;
    expect(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 4)).toEqual([
      '--tools',
      'Read,Grep,Glob',
      '--allowedTools',
      // Only inside the working folder: a PR cannot make the reviewer read keys or /proc.
      'Read(./**),Grep(./**),Glob(./**)',
    ]);
    expect(options.cwd).toBe('/work/repo');
    expect(options.timeoutMs).toBe(10 * 60_000);
  });

  it('collects the files the reviewer read', async () => {
    const cwd = path.resolve('/work/repo');
    const read = (file_path: string) => ({ type: 'tool_use', name: 'Read', input: { file_path } });
    const stdout = [
      JSON.stringify({ type: 'system', subtype: 'init' }),
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{ type: 'text', text: 'Reading.' }, read(path.join(cwd, 'src/a.ts'))],
        },
      }),
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            read('/etc/passwd'),
            { type: 'tool_use', name: 'Grep', input: { pattern: 'x' } },
          ],
        },
      }),
      JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '{}' }),
    ].join('\n');
    const answer = await askClaude(
      { model: 'm', prompt: 'p', tools: ['Read', 'Grep', 'Glob'], cwd },
      { run: fakeRunner(stdout) },
    );
    expect(answer.reads).toEqual(['src/a.ts']);
  });

  it("gives the Claude process its login and system variables, not the app's secrets", async () => {
    vi.stubEnv('GITHUB_WEBHOOK_SECRET', 'webhook-secret');
    vi.stubEnv('ENCRYPTION_KEY', 'encryption-key');
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'claude-login');
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/data/claude');
    const run = fakeRunner(success('{}'));
    await askClaude({ model: 'm', prompt: 'p' }, { run });
    const [, , options] = run.mock.calls[0]!;
    vi.unstubAllEnvs();
    expect(options.env).toMatchObject({
      CLAUDE_CODE_OAUTH_TOKEN: 'claude-login',
      CLAUDE_CONFIG_DIR: '/data/claude',
    });
    expect(Object.keys(options.env ?? {}).some((name) => name.toUpperCase() === 'PATH')).toBe(true);
    expect(options.env).not.toHaveProperty('GITHUB_WEBHOOK_SECRET');
    expect(options.env).not.toHaveProperty('ENCRYPTION_KEY');
  });

  it('passes a custom system prompt', async () => {
    const run = fakeRunner(success('ok'));
    await askClaude({ model: 'm', prompt: 'p', system: 'Only code.' }, { run });
    expect(run.mock.calls[0]![1].at(-1)).toBe('Only code.');
  });

  it('throws when Claude Code reports an error', async () => {
    const run = fakeRunner(stream({ is_error: true, result: 'Not logged in' }));
    await expect(askClaude({ model: 'm', prompt: 'p' }, { run })).rejects.toThrow(
      /Claude \(m\) failed: Not logged in/,
    );
  });

  it('throws a clear error when there is no result event', async () => {
    const run = vi.fn<ProcessRunner>(async () => ({ code: 1, stdout: '', stderr: 'boom' }));
    const promise = askClaude({ model: 'm', prompt: 'p' }, { run });
    await expect(promise).rejects.toBeInstanceOf(ClaudeError);
    await expect(askClaude({ model: 'm', prompt: 'p' }, { run })).rejects.toThrow(
      /exited with code 1 without a result\. Output: boom/,
    );
  });

  it('reports a missing CLI', async () => {
    await expect(
      askClaude({ model: 'm', prompt: 'p' }, { command: 'definitely-not-a-real-cli-qa' }),
    ).rejects.toThrow(/Could not find the Claude Code CLI/);
  });
});

describe('userMessage', () => {
  it('puts images before the prompt as base64 blocks', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'qa-img-'));
    try {
      const png = path.join(dir, 'shot.png');
      writeFileSync(png, Buffer.from([1, 2, 3]));
      const message = JSON.parse(await userMessage('What is shown?', [png]));
      expect(message.message.content).toEqual([
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AQID' } },
        { type: 'text', text: 'What is shown?' },
      ]);
      await expect(userMessage('x', [path.join(dir, 'notes.txt')])).rejects.toThrow(
        /Unsupported image type/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('turn limit', () => {
  it('passes --max-turns only to calls with tools', async () => {
    const run = fakeRunner(success('{}'));
    await askClaude(
      { model: 'm', prompt: 'p', tools: ['Read'], cwd: tmpdir(), maxTurns: 16 },
      { run },
    );
    await askClaude({ model: 'm', prompt: 'p', maxTurns: 16 }, { run });
    const [withTools, without] = run.mock.calls.map(([, args]) => args);
    expect(withTools!.join(' ')).toContain('--max-turns 16');
    expect(without).not.toContain('--max-turns');
  });

  it('throws MaxTurnsError when the call runs out of turns', async () => {
    const out = [
      JSON.stringify({ type: 'system', subtype: 'init' }),
      JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true }),
    ].join('\n');
    const failed = askClaude(
      { model: 'm', prompt: 'p', tools: ['Read'], cwd: tmpdir(), maxTurns: 2 },
      { run: fakeRunner(out) },
    );
    await expect(failed).rejects.toBeInstanceOf(MaxTurnsError);
    await expect(failed).rejects.toBeInstanceOf(ClaudeError);
  });
});

describe('MCP servers per call', () => {
  const servers = { 'verdictqa-index': { command: 'node', args: ['server.js'], env: { X: '1' } } };

  it('adds an inline --mcp-config and allows the servers tools, only for calls with tools', async () => {
    const run = fakeRunner(success('{}'));
    await askClaude(
      { model: 'm', prompt: 'p', tools: ['Read'], cwd: tmpdir(), mcpServers: servers },
      { run },
    );
    await askClaude({ model: 'm', prompt: 'p', mcpServers: servers }, { run });
    const [withTools, without] = run.mock.calls.map(([, args]) => args);
    const at = withTools!.indexOf('--mcp-config');
    expect(JSON.parse(withTools![at + 1]!)).toEqual({ mcpServers: servers });
    expect(withTools).toContain('mcp__verdictqa-index__*');
    expect(withTools).toContain('--strict-mcp-config');
    expect(without).not.toContain('--mcp-config');
  });

  it('adds nothing without servers', () => {
    expect(mcpArgs()).toEqual([]);
    expect(mcpArgs({})).toEqual([]);
  });
});
