import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { askClaude, ClaudeError, DEFAULT_SYSTEM_PROMPT } from '../src/claude';
import type { ProcessRunner } from '../src/process';

const success = (result: string) =>
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result,
    duration_ms: 1200,
    total_cost_usd: 0.0012,
  });

function fakeRunner(stdout: string, code = 0) {
  return vi.fn<ProcessRunner>(async () => ({ code, stdout, stderr: '' }));
}

describe('askClaude', () => {
  it('runs claude -p headless with the prompt on stdin and returns the text', async () => {
    const run = fakeRunner(success('pong'));
    const log = vi.fn();

    const answer = await askClaude(
      { model: 'claude-haiku-5-5', prompt: 'Reply with: pong', label: 'smoke' },
      { run, log, command: 'claude' },
    );

    expect(answer).toMatchObject({ text: 'pong', model: 'claude-haiku-5-5', costUsd: 0.0012 });
    expect(answer.durationMs).toBeGreaterThanOrEqual(0);

    const [command, args, options] = run.mock.calls[0]!;
    expect(command).toBe('claude');
    expect(args).toEqual([
      '-p',
      '--model',
      'claude-haiku-5-5',
      '--output-format',
      'json',
      '--tools',
      '',
      '--strict-mcp-config',
      '--setting-sources',
      '',
      '--no-session-persistence',
      '--system-prompt',
      DEFAULT_SYSTEM_PROMPT,
    ]);
    expect(options.input).toBe('Reply with: pong');
    expect(options.cwd).toBe(tmpdir());
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^claude smoke claude-haiku-5-5 \d+\.\ds ~\$0\.0012$/),
    );
  });

  it('passes a custom system prompt', async () => {
    const run = fakeRunner(success('ok'));
    await askClaude({ model: 'm', prompt: 'p', system: 'Only code.' }, { run });
    expect(run.mock.calls[0]![1].at(-1)).toBe('Only code.');
  });

  it('throws when Claude Code reports an error', async () => {
    const run = fakeRunner(
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: true,
        result: 'Not logged in',
      }),
    );
    await expect(askClaude({ model: 'm', prompt: 'p' }, { run })).rejects.toThrow(
      /Claude \(m\) failed: Not logged in/,
    );
  });

  it('throws a clear error when the output is not JSON', async () => {
    const run = vi.fn<ProcessRunner>(async () => ({ code: 1, stdout: '', stderr: 'boom' }));
    const promise = askClaude({ model: 'm', prompt: 'p' }, { run });
    await expect(promise).rejects.toBeInstanceOf(ClaudeError);
    await expect(askClaude({ model: 'm', prompt: 'p' }, { run })).rejects.toThrow(
      /exited with code 1 without a JSON result\. Output: boom/,
    );
  });

  it('reports a missing CLI', async () => {
    await expect(
      askClaude({ model: 'm', prompt: 'p' }, { command: 'definitely-not-a-real-cli-qa' }),
    ).rejects.toThrow(/Could not find the Claude Code CLI/);
  });
});
